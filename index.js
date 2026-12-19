const OWNER_ID = "5054224811";
const CHANNEL_ID = "-1005765336378";
const GROUP_ID = "-1002025273561";

const GROUP_LINK = "https://t.me/Filmeduniya_Bot";
const BOT_LINK = "https://t.me/Filme_01_Adda_Bot";

const TMDB_IMAGE = "https://image.tmdb.org/t/p/";
const TMDB_NOTICE =
  "This product uses the TMDB API but is not endorsed or certified by TMDB.";

async function telegram(env, method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram API error: ${method}`);
  }

  return result.result;
}

async function initDB(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS bot_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'collecting',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS bot_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      file_id TEXT NOT NULL,
      caption TEXT NOT NULL,
      movie_name TEXT NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS custom_buttons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS rename_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'collecting',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS rename_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      original_name TEXT NOT NULL,
      renamed_name TEXT NOT NULL
    )
  `).run();


  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS tmdb_ocr_cache (
      file_path TEXT PRIMARY KEY,
      parsed_text TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS auto_delete_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      delete_at INTEGER NOT NULL
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_auto_delete_due
    ON auto_delete_messages(delete_at)
  `).run();

}

function extractMovieName(caption) {
  const firstLine = (caption.split(/\r?\n/)[0] || "").trim();

  let name = firstLine.split("#")[0].trim();

  name = name
    .replace(/[✅✔️☑️].*$/u, "")
    .replace(/\s+(HDTC|HDRip|WEB-DL|WEBRip|CAMRip|BluRay|DVDRip).*$/i, "")
    .trim();

  return name.substring(0, 256) || "Movie";
}

async function reply(env, chatId, text, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...extra
  });
}

const IMAGE_DELETE_NOTICE =
  "\n\n⚠️ Alert\n\n" +
  "This image will be deleted in 10 mins 🫥\n" +
  "(Due to Copyright Issues)\n\n" +
  "Please save the image";

const ARTWORK_DELETE_NOTICE =
  "\n\n⚠️ Alert\n\n" +
  "This image will be deleted in 5 mins 🫥\n" +
  "(Due to Copyright Issues)\n\n" +
  "Please save the image";

async function registerAutoDelete(env, chatId, sentMessage, minutes = 10) {
  if (!sentMessage?.message_id) return;

  try {
    await env.DB.prepare(`
      DELETE FROM auto_delete_messages
      WHERE chat_id = ? AND message_id = ?
    `).bind(
      String(chatId),
      Number(sentMessage.message_id)
    ).run();

    await env.DB.prepare(`
      INSERT INTO auto_delete_messages (chat_id, message_id, delete_at)
      VALUES (?, ?, ?)
    `).bind(
      String(chatId),
      Number(sentMessage.message_id),
      Date.now() + minutes * 60 * 1000
    ).run();
  } catch (error) {
    console.log("Auto-delete scheduling error:", error.message);
  }
}

/* =========================
   TMDB API
========================= */

const tmdbMemoryCache = new Map();

async function tmdb(env, path, params = {}) {
  if (!env.TMDB_API_KEY) {
    throw new Error("TMDB_API_KEY secret is missing.");
  }

  const cacheKey = path + JSON.stringify(
    Object.entries(params).sort(([a], [b]) => a.localeCompare(b))
  );

  const cached = tmdbMemoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  if (cached) tmdbMemoryCache.delete(cacheKey);

  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", env.TMDB_API_KEY);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url.toString(), {
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.status_message || "TMDB request failed.");
  }

  tmdbMemoryCache.set(cacheKey, {
    data,
    expiresAt: Date.now() + 180000
  });

  if (tmdbMemoryCache.size > 100) {
    tmdbMemoryCache.delete(tmdbMemoryCache.keys().next().value);
  }

  return data;
}

function mediaLabel(type) {
  return type === "tv" ? "Series" : "Movie";
}

function titleOf(item) {
  return item.title || item.name || "Unknown title";
}

function yearOf(item) {
  const date = item.release_date || item.first_air_date || "";
  return date ? date.substring(0, 4) : "Year unknown";
}

async function searchTitles(env, chatId, query, direct = false) {
  const yearMatch = query.match(/\b(19\d{2}|20\d{2})\b/);
  const cleanQuery = query.replace(/\b(19\d{2}|20\d{2})\b/g, "").trim() || query;

  const [movieData, tvData] = await Promise.all([
    tmdb(env, "/search/movie", {
      query: cleanQuery,
      include_adult: false,
      language: "en-US",
      page: 1,
      ...(yearMatch ? { year: Number(yearMatch[1]) } : {})
    }),
    tmdb(env, "/search/tv", {
      query: cleanQuery,
      include_adult: false,
      language: "en-US",
      page: 1,
      ...(yearMatch ? { first_air_date_year: Number(yearMatch[1]) } : {})
    })
  ]);

  const normalize = value =>
    String(value || "").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "");

  const wanted = normalize(cleanQuery);

  const results = [
    ...(movieData.results || []).map(x => ({ ...x, media_type: "movie" })),
    ...(tvData.results || []).map(x => ({ ...x, media_type: "tv" }))
  ].filter(x => !x.adult && (x.poster_path || x.backdrop_path));

  const unique = new Map();
  for (const item of results) {
    unique.set(`${item.media_type}-${item.id}`, item);
  }

  const ranked = [...unique.values()].map(item => {
    const name = normalize(titleOf(item));
    const exact = name === wanted;
    const starts = name.startsWith(wanted) || wanted.startsWith(name);
    const score =
      (exact ? 100000 : starts ? 10000 : name.includes(wanted) ? 3000 : 0) +
      Number(item.vote_count || 0) * 0.1 +
      Number(item.popularity || 0);

    return { item, score };
  }).sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map(x => x.item);

  if (!ranked.length) {
    return reply(env, chatId, "❌ No movie or series found. Try the exact title or add its release year.");
  }

  const keyboard = ranked.map(item => [{
    text: `${item.media_type === "tv" ? "📺" : "🎬"} ${titleOf(item)} (${yearOf(item) || "Year N/A"})`,
    callback_data: `pick|${item.media_type}|${item.id}|${direct ? "d" : "p"}`
  }]);

  const first = ranked[0];
  const imagePath = first.poster_path || first.backdrop_path;
  const imageUrl = `${TMDB_IMAGE}w500${imagePath}`;

  const sent = await telegram(env, "sendPhoto", {
    chat_id: chatId,
    photo: imageUrl,
    caption: `🔎 TMDB results for: ${query}\n\nSelect the correct title below.\n\n${TMDB_NOTICE}${IMAGE_DELETE_NOTICE}`,
    reply_markup: { inline_keyboard: keyboard }
  });
  await registerAutoDelete(env, chatId, sent);
}

async function showProviders(env, message, type, id) {
  let data;

  try {
    data = await tmdb(env, `/${type}/${id}/watch/providers`);
  } catch (error) {
    console.log("Provider loading error:", error.message);
    return showCategories(env, message, type, id, 0);
  }

  const country = data.results?.IN;

  const providers = [
    ...(country?.flatrate || []),
    ...(country?.free || []),
    ...(country?.ads || []),
    ...(country?.rent || []),
    ...(country?.buy || [])
  ];

  const unique = [];
  const seen = new Set();

  for (const provider of providers) {
    if (!seen.has(provider.provider_id)) {
      seen.add(provider.provider_id);
      unique.push(provider);
    }
  }

  const keyboard = [[{
    text: "🌐 All Platforms",
    callback_data: `prov|${type}|${id}|0`
  }]];

  for (const provider of unique.slice(0, 18)) {
    keyboard.push([{
      text: provider.provider_name.substring(0, 50),
      callback_data: `prov|${type}|${id}|${provider.provider_id}`
    }]);
  }

  keyboard.push([{
    text: "⬅️ Artwork Categories",
    callback_data: `cats|${type}|${id}|0`
  }]);

  const messageText = unique.length
    ? "📺 India OTT availability\n\nSelect a platform:"
    : "⚠️ India watch-provider information is unavailable.\n\nYou can still browse all TMDB artwork.";

  await telegram(env, "editMessageCaption", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    caption: `${messageText}\n\n${TMDB_NOTICE}`,
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function showCategories(env, message, type, id, providerId = 0) {
  const providerText = providerId === 0
    ? "All Platforms"
    : "Selected OTT provider";

  let portraitCount = 0;
  let landscapeCount = 0;
  let logoCount = 0;

  try {
    const artwork = await tmdb(env, `/${type}/${id}/images`);
    portraitCount = uniqueArtwork(artwork.posters || []).length;
    landscapeCount = uniqueArtwork(artwork.backdrops || []).length;
    logoCount = uniqueArtwork(artwork.logos || []).length;
  } catch (error) {
    console.log("Artwork count loading error:", error.message);
  }

  await telegram(env, "editMessageCaption", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    caption:
      `🎨 Artwork categories\n\nPlatform filter: ${providerText}\n\n` +
      "Choose artwork type:\n\n" +
      TMDB_NOTICE,
    reply_markup: {
      inline_keyboard: [
        [{ text: `🖼️ Portrait (${portraitCount})`, callback_data: `art|${type}|${id}|poster|0|${providerId}` }],
        [{ text: `🌄 Landscape (${landscapeCount})`, callback_data: `art|${type}|${id}|backdrop|0|${providerId}` }],
        [{ text: `🏷️ Logos (${logoCount})`, callback_data: `art|${type}|${id}|logo|0|${providerId}` }],
        [{ text: "⬅️ Back", callback_data: `back|${type}|${id}` }]
      ]
    }
  });
}

/* =========================
   ARTWORK DISPLAY
========================= */


function uniqueArtwork(images) {
  const seen = new Set();
  return images.filter(item => {
    if (!item.file_path || seen.has(item.file_path)) return false;
    seen.add(item.file_path);
    return true;
  });
}

function posterLanguageName(code) {
  const names = {
    en: "English", hi: "Hindi", kn: "Kannada",
    ur: "Urdu", ta: "Tamil", te: "Telugu",
    ml: "Malayalam", bn: "Bengali", mr: "Marathi",
    pa: "Punjabi", gu: "Gujarati", fr: "French",
    es: "Spanish", de: "German", ja: "Japanese",
    ko: "Korean", zh: "Chinese", ar: "Arabic",
    ru: "Russian", it: "Italian", pt: "Portuguese",
    tr: "Turkish", th: "Thai", id: "Indonesian"
  };
  return names[code] || code.toUpperCase();
}

async function showPosterLanguages(env, message, type, id, providerId = 0) {
  const data = await tmdb(env, `/${type}/${id}/images`);

  const posters = uniqueArtwork(data.posters || []);

  const languages = [...new Set(
    posters.map(item => item.iso_639_1).filter(Boolean)
  )].sort();

  const rows = [];

  rows.push([{
    text: `🌐 All Languages (${posters.length})`,
    callback_data: `lang|${type}|${id}|all|0|${providerId}`
  }]);

  for (const code of languages) {
    const count = posters.filter(item => item.iso_639_1 === code).length;
    rows.push([{
      text: `${posterLanguageName(code)} (${count})`,
      callback_data: `lang|${type}|${id}|${code}|0|${providerId}`
    }]);
  }

  rows.push([{
    text: "⬅️ Back to Posters",
    callback_data: `art|${type}|${id}|poster|0|${providerId}`
  }]);

  return telegram(env, "editMessageCaption", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    caption: `🌐 **Select Poster Language**\n\nAvailable languages: ${languages.length}\nUnique posters: ${posters.length}\n\n${TMDB_NOTICE}`,
    parse_mode: "Markdown",
    reply_markup: { inline_keyboard: rows }
  });
}


function normalizeOcrText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

async function getArtworkOcr(env, item, allowScan = true) {
  if (!env.OCR_SPACE_API_KEY || !item.file_path) return null;

  try {
    const cached = await env.DB.prepare(
      "SELECT parsed_text FROM tmdb_ocr_cache WHERE file_path = ?"
    ).bind(item.file_path).first();

    if (cached) return cached.parsed_text;
    if (!allowScan) return undefined;

    const imageUrl =
      `${TMDB_IMAGE}w500${item.file_path}`;

    const body = new URLSearchParams({
      apikey: env.OCR_SPACE_API_KEY,
      url: imageUrl,
      language: "eng",
      isOverlayRequired: "false",
      scale: "true"
    });

    const response = await fetch(
      "https://api.ocr.space/parse/image",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body
      }
    );

    if (!response.ok) return null;

    const result = await response.json();

    if (result.IsErroredOnProcessing ||
        !result.ParsedResults) return null;

    const parsedText = result.ParsedResults
      .map(x => x.ParsedText || "")
      .join(" ");

    await env.DB.prepare(`
      INSERT OR REPLACE INTO tmdb_ocr_cache
      (file_path, parsed_text)
      VALUES (?, ?)
    `).bind(item.file_path, parsedText).run();

    return parsedText;
  } catch (error) {
    console.log("OCR error:", error.message);
    return null;
  }
}

function artworkHasTitle(ocrText, titleCandidates) {
  const text = normalizeOcrText(ocrText);
  if (!text) return false;

  for (const candidate of titleCandidates) {
    const normalized = normalizeOcrText(candidate);
    if (!normalized) continue;

    if (text.includes(normalized)) return true;

    const words = normalized.split(/\s+/)
      .filter(word => word.length >= 2);

    if (!words.length) continue;

    const matched = words.filter(word => text.includes(word)).length;

    if (words.length === 1 && matched === 1) return true;

    if (words.length > 1 &&
        matched >= Math.ceil(words.length * 0.6)) return true;
  }

  return false;
}

async function sortArtworkByTitle(env, type, id, images, allowScan = true) {
  if (!env.OCR_SPACE_API_KEY || !images.length) return images;

  try {
    const details = await tmdb(env, `/${type}/${id}`);

    const titleCandidates = [
      details.title,
      details.name,
      details.original_title,
      details.original_name
    ].filter(Boolean);

    if (!titleCandidates.length) return images;

    const results = new Array(images.length);
    let next = 0;

    async function worker() {
      while (true) {
        const index = next++;
        if (index >= images.length) return;

        const text = await getArtworkOcr(env, images[index], allowScan);

        results[index] = {
          item: images[index],
          matched: text === undefined
            ? undefined
            : artworkHasTitle(text, titleCandidates)
        };
      }
    }

    await Promise.all([
      worker(),
      worker()
    ]);

    if (results.some(result => result.matched === undefined)) {
      return null;
    }

    return results
      .sort((a, b) => Number(b.matched) - Number(a.matched))
      .map(result => result.item);

  } catch (error) {
    console.log("Artwork title sorting error:", error.message);
    return images;
  }
}

const artworkOrderCache = new Map();
const artworkSortPending = new Set();

async function showArtwork(
  env, message, type, id, category,
  index = 0, providerId = 0, language = "all", ctx = null
) {
  const data = await tmdb(env, `/${type}/${id}/images`);

  let movieTitle = "Unknown Title";
  let releaseYear = "";

  try {
    const details = await tmdb(env, `/${type}/${id}`);
    movieTitle = details.title || details.name || movieTitle;

    const releaseDate = details.release_date || details.first_air_date || "";
    releaseYear = releaseDate ? releaseDate.slice(0, 4) : "";
  } catch (error) {
    console.log("Artwork title lookup error:", error.message);
  }

  const artworkTypeLabel = category === "poster"
    ? "Portrait"
    : category === "backdrop"
      ? "Landscape"
      : "Logo";


  const key = category === "poster"
    ? "posters"
    : category === "backdrop"
      ? "backdrops"
      : "logos";

  let images = data[key] || [];

  if (category === "poster") {
    images = uniqueArtwork(images);

    if (language !== "all") {
      images = images.filter(item => item.iso_639_1 === language);
    }
  } else if (category === "backdrop") {
    images = uniqueArtwork(images);
  }

  if (category === "poster" || category === "backdrop") {
    const orderKey = `${type}:${id}:${category}:${language}`;
    let cachedOrder = artworkOrderCache.get(orderKey);

    if (cachedOrder && cachedOrder.expiresAt > Date.now()) {
      const positions = new Map(
        cachedOrder.filePaths.map((path, i) => [path, i])
      );

      images = [...images].sort(
        (a, b) =>
          (positions.get(a.file_path) ?? 999999) -
          (positions.get(b.file_path) ?? 999999)
      );
    } else {
      if (cachedOrder) artworkOrderCache.delete(orderKey);

      // Keep Next/Previous fast. OCR sorting runs in background.
      if (
        ctx &&
        env.OCR_SPACE_API_KEY &&
        !artworkSortPending.has(orderKey)
      ) {
        artworkSortPending.add(orderKey);
        const imagesForSorting = [...images];

        ctx.waitUntil((async () => {
          try {
            const sorted = await sortArtworkByTitle(
              env, type, id, imagesForSorting, true
            );

            if (sorted) {
              artworkOrderCache.set(orderKey, {
                filePaths: sorted.map(item => item.file_path),
                expiresAt: Date.now() + 300000
              });

              if (artworkOrderCache.size > 100) {
                artworkOrderCache.delete(
                  artworkOrderCache.keys().next().value
                );
              }
            }
          } catch (error) {
            console.log("Background OCR error:", error.message);
          } finally {
            artworkSortPending.delete(orderKey);
          }
        })());
      }
    }
  }

  if (!images.length) {
    return telegram(env, "editMessageCaption", {
      chat_id: message.chat.id,
      message_id: message.message_id,
      caption: `❌ No ${category} artwork available.\n\n${TMDB_NOTICE}`,
      reply_markup: {
        inline_keyboard: [[{
          text: "⬅️ Categories",
          callback_data: `cats|${type}|${id}|${providerId}`
        }]]
      }
    });
  }

  const position = Math.max(0, Math.min(index, images.length - 1));
  const item = images[position];
  const imageUrl = `${TMDB_IMAGE}original${item.file_path}`;

  const navigation = [];

  if (position > 0) {
    navigation.push({
      text: "⬅️ Previous",
      callback_data: `img|${type}|${id}|${category}|${position - 1}|${providerId}|${language}`
    });
  }

  if (position < images.length - 1) {
    navigation.push({
      text: "Next ➡️",
      callback_data: `img|${type}|${id}|${category}|${position + 1}|${providerId}|${language}`
    });
  }

  const keyboard = [];
  if (navigation.length) keyboard.push(navigation);

  if (category === "poster") {
    keyboard.push([{
      text: "🌐 Language",
      callback_data: `langs|${type}|${id}|${providerId}`
    }]);
  }

  keyboard.push([{ text: "🌐 Original Image URL", url: imageUrl }]);
  keyboard.push([{
    text: "⬅️ Categories",
    callback_data: `cats|${type}|${id}|${providerId}`
  }]);

  const languageLabel = category === "poster"
    ? (language === "all" ? "All Languages" : posterLanguageName(language))
    : "";

  const updatedMessage = await telegram(env, "editMessageMedia", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    media: {
      type: "photo",
      media: imageUrl,
      caption:
        `🎬 ${mediaLabel(type)}: ${movieTitle}${releaseYear ? ` (${releaseYear})` : ""}\n` +
        `🖼️ Type: ${artworkTypeLabel}\n` +
        (category === "poster" ? `🌐 Language: ${languageLabel}\n` : "") +
        `📄 Image: ${position + 1}/${images.length}\n\n` +
        TMDB_NOTICE +
        ARTWORK_DELETE_NOTICE
    },
    reply_markup: { inline_keyboard: keyboard }
  });

  // Restart the 5-minute expiry after artwork navigation.
  await registerAutoDelete(env, message.chat.id, updatedMessage, 5);
  return updatedMessage;
}

/* =========================
   YOUTUBE THUMBNAIL
========================= */

function extractYoutubeId(input) {
  try {
    const url = new URL(input);

    let id = "";

    if (url.hostname.includes("youtu.be")) {
      id = url.pathname.slice(1);
    } else if (url.hostname.includes("youtube.com")) {
      id = url.searchParams.get("v") || "";

      if (!id && url.pathname.startsWith("/shorts/")) {
        id = url.pathname.split("/")[2] || "";
      }

      if (!id && url.pathname.startsWith("/embed/")) {
        id = url.pathname.split("/")[2] || "";
      }
    }

    return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

async function sendYoutubeThumbnail(env, message, input) {
  const chatId = message.chat.id;
  const id = extractYoutubeId(input);

  if (!id) {
    return reply(
      env,
      chatId,
      "❌ Invalid YouTube link.\n\nExample:\n/y https://youtu.be/VIDEO_ID"
    );
  }

  const maxres = `https://img.youtube.com/vi/${id}/maxresdefault.jpg`;
  const high = `https://img.youtube.com/vi/${id}/hqdefault.jpg`;
  const caption =
    `🎬 YouTube Thumbnail\n\nVideo ID: ${id}${IMAGE_DELETE_NOTICE}`;

  let sent;

  try {
    sent = await telegram(env, "sendPhoto", {
      chat_id: chatId,
      photo: maxres,
      caption,
      reply_markup: {
        inline_keyboard: [[
          { text: "🌐 Open Thumbnail", url: maxres }
        ]]
      }
    });
  } catch (error) {
    sent = await telegram(env, "sendPhoto", {
      chat_id: chatId,
      photo: high,
      caption,
      reply_markup: {
        inline_keyboard: [[
          { text: "🌐 Open Thumbnail", url: high }
        ]]
      }
    });
  }

  await registerAutoDelete(env, chatId, sent);
}

/* =========================
   BOT START
========================= */

async function requestWorkerRedeploy(env, message) {
  if (!env.GITHUB_TOKEN) {
    return reply(env, message.chat.id, "❌ GITHUB_TOKEN secret missing.");
  }

  try {
    const response = await fetch(
      "https://api.github.com/repos/MunaKassab/Copytextbot/actions/workflows/deploy.yml/dispatches",
      {
        method: "POST",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ref: "main" })
      }
    );

    if (!response.ok) {
      const error = await response.text();
      console.log("GitHub restart error:", error);
      return reply(env, message.chat.id, "❌ Deployment request failed.");
    }

    await reply(
      env,
      message.chat.id,
      "⏳ Restart request sent. Deployment complete hone par confirmation milega."
    );
  } catch (error) {
    console.log("Restart error:", error.message);
    await reply(env, message.chat.id, "❌ Restart request failed.");
  }
}

async function showCommandList(env, message) {
  await reply(
    env,
    message.chat.id,
    "Bot ke sare commands.\n\n" +
    "/post - Start movie batch\n" +
    "/done - Finish movie batch\n" +
    "/cancel - Cancel movie batch\n" +
    "/myid - Show your ID\n" +
    "/addbutton Name | Link - Add button\n" +
    "/buttons - Show buttons\n" +
    "/removebutton ID - Remove button\n" +
    "/rename - Start rename batch\n" +
    "/renamedone - Finish rename batch\n\n" +
    "/p Movie Name - Search with OTT selection\n" +
    "/tmdb Movie Name - Direct TMDB search\n" +
    "/y YouTube Link - Get thumbnail\n\n" +
    "/restart - Redeploy bot\n" +
    "/cmd_list - Show all commands"
  );
}

async function startBot(env, message) {
  try {
    await telegram(env, "setMyCommands", {
      scope: { type: "all_private_chats" },
      commands: [
        { command: "start", description: "Welcome" },
        { command: "cmd_list", description: "Show all commands" },
        { command: "restart", description: "Redeploy bot" },
        { command: "post", description: "Start movie batch" },
        { command: "done", description: "Finish movie batch" },
        { command: "cancel", description: "Cancel movie batch" },
        { command: "myid", description: "Show your ID" },
        { command: "addbutton", description: "Add custom button" },
        { command: "buttons", description: "Show custom buttons" },
        { command: "removebutton", description: "Remove custom button" },
        { command: "rename", description: "Start rename batch" },
        { command: "renamedone", description: "Finish rename batch" },
        { command: "p", description: "Search movie and OTT" },
        { command: "tmdb", description: "Direct TMDB search" },
        { command: "y", description: "YouTube thumbnail" }
      ]
    });
  } catch (error) {
    console.log("Command menu error:", error.message);
  }

  await reply(env, message.chat.id, "Welcome To Filmi Duniya Boy.");
}

/* =========================
   ORIGINAL BATCH SYSTEM
========================= */

async function addCustomButton(env, message, text) {
  const parts = text.split("|");
  const name = (parts[0] || "").trim();
  const url = (parts[1] || "").trim();

  if (!name || !url) {
    return reply(
      env,
      message.chat.id,
      "❌ Format:\n/addbutton Button Name | https://example.com"
    );
  }

  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol)) {
      throw new Error("Invalid URL");
    }
  } catch {
    return reply(env, message.chat.id, "❌ Please enter a valid http/https link.");
  }

  const result = await env.DB.prepare(`
    INSERT INTO custom_buttons (name, url)
    VALUES (?, ?)
  `).bind(name.substring(0, 64), url).run();

  await reply(
    env,
    message.chat.id,
    `✅ Button added!\n\nID: ${result.meta.last_row_id}\nName: ${name}`
  );
}

async function showCustomButtons(env, message) {
  const result = await env.DB.prepare(`
    SELECT id, name, url FROM custom_buttons ORDER BY id ASC
  `).all();

  if (!result.results.length) {
    return reply(env, message.chat.id, "No custom buttons found.");
  }

  const list = result.results.map(button =>
    `ID: ${button.id}\nName: ${button.name}\nLink: ${button.url}`
  );

  await reply(env, message.chat.id, "🔘 CUSTOM BUTTONS\n\n" + list.join("\n\n"));
}

async function removeCustomButton(env, message, text) {
  const id = Number(text.trim());

  if (!Number.isInteger(id) || id <= 0) {
    return reply(env, message.chat.id, "❌ Use: /removebutton ID");
  }

  const existing = await env.DB.prepare(`
    SELECT id FROM custom_buttons WHERE id = ?
  `).bind(id).first();

  if (!existing) {
    return reply(env, message.chat.id, "❌ Button ID not found.");
  }

  await env.DB.prepare(`
    DELETE FROM custom_buttons WHERE id = ?
  `).bind(id).run();

  await reply(env, message.chat.id, `✅ Button ${id} removed.`);
}

async function getCustomButtonRows(env) {
  const result = await env.DB.prepare(`
    SELECT name, url FROM custom_buttons ORDER BY id ASC
  `).all();

  return result.results.map(button => [
    { text: button.name, url: button.url }
  ]);
}

// RENAME BATCH FEATURE

async function renameFilename(env, message, args) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  // Start rename batch
  if (!args) {
    const active = await env.DB.prepare(`
      SELECT id FROM rename_batches
      WHERE user_id = ? AND status = 'collecting'
      ORDER BY id DESC LIMIT 1
    `).bind(userId).first();

    if (active) {
      return reply(
        env,
        chatId,
        "⚠️ Rename batch already active.\nSend files or use /renamedone."
      );
    }

    await env.DB.prepare(`
      INSERT INTO rename_batches (user_id, chat_id, status)
      VALUES (?, ?, 'collecting')
    `).bind(userId, chatId).run();

    return reply(
      env,
      chatId,
      "✅ RENAME BATCH STARTED!\n\n" +
      "Ab maximum 50 video/document files bhejo.\n\n" +
      "Finish karne ke liye: /renamedone"
    );
  }

  // Keep old single filename behavior
  const renamed = args.replace(/_/g, " ");

  await reply(
    env,
    chatId,
    `✅ Renamed filename:\n\n${renamed}`
  );
}

async function finishRenameBatch(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  const batch = await env.DB.prepare(`
    SELECT id FROM rename_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (!batch) {
    return reply(
      env,
      chatId,
      "❌ No active rename batch.\nFirst send /rename."
    );
  }

  const files = await env.DB.prepare(`
    SELECT renamed_name
    FROM rename_files
    WHERE batch_id = ?
    ORDER BY id ASC
  `).bind(batch.id).all();

  if (!files.results.length) {
    return reply(env, chatId, "❌ No files received in this batch.");
  }

  await env.DB.prepare(`
    UPDATE rename_batches
    SET status = 'completed'
    WHERE id = ?
  `).bind(batch.id).run();

  const lines = files.results.map((file, index) =>
    `${index + 1}. ${file.renamed_name}`
  );

  let output =
    `✅ RENAME COMPLETED!\n\nTotal Files: ${lines.length}\n\n`;

  for (const line of lines) {
    if ((output + line + "\n").length > 3500) {
      await reply(env, chatId, output);
      output = "";
    }

    output += line + "\n";
  }

  if (output) {
    await reply(env, chatId, output);
  }
}

async function collectRenameFile(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  const batch = await env.DB.prepare(`
    SELECT id FROM rename_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (!batch) {
    return false;
  }

  const file = message.document || message.video;

  if (!file) {
    return false;
  }

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM rename_files
    WHERE batch_id = ?
  `).bind(batch.id).first();

  if (count.total >= 50) {
    await reply(
      env,
      chatId,
      "⚠️ Maximum 50 files reached.\nAb /renamedone bhejo."
    );

    return true;
  }

  const originalName =
    file.file_name ||
    message.caption ||
    "Unknown";

  const renamedName = originalName.replace(/_/g, " ");

  await env.DB.prepare(`
    INSERT INTO rename_files (
      batch_id,
      original_name,
      renamed_name
    )
    VALUES (?, ?, ?)
  `).bind(
    batch.id,
    originalName,
    renamedName
  ).run();

  await reply(
    env,
    chatId,
    `✅ File ${count.total + 1}/50 added.\n\n${renamedName}`
  );

  return true;
}

// ORIGINAL DOCUMENT HANDLER

async function renameDocument(env, message) {
  const document = message.document;

  if (!document) return;

  const originalName = document.file_name || "file";
  const renamed = originalName.replace(/_/g, " ");

  try {
    await telegram(env, "sendDocument", {
      chat_id: message.chat.id,
      document: document.file_id,
      caption: message.caption || "",
      reply_markup: undefined
    });

    await reply(
      env,
      message.chat.id,
      `✅ File received.\nFilename: ${renamed}\n\nNote: Telegram Bot API does not let a bot rename an existing file by reusing its file_id.`
    );
  } catch (error) {
    console.log("Document error:", error.message);
    await reply(env, message.chat.id, "❌ Document processing failed.");
  }
}


async function startBatch(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  const existing = await env.DB.prepare(`
    SELECT id FROM bot_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (existing) {
    return reply(env, chatId, "⚠️ Your batch is already active. Send photos or use /done.");
  }

  const result = await env.DB.prepare(`
    INSERT INTO bot_batches (user_id, chat_id, status)
    VALUES (?, ?, 'collecting')
  `).bind(userId, chatId).run();

  console.log("Batch created:", result.meta?.last_row_id);

  await reply(
    env,
    chatId,
    "✅ Batch started!\n\nSend thumbnail + full movie caption together.\nMaximum 50 posts.\n\nAfter finishing, send /done."
  );
}

async function receivePhoto(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  if (!message.caption) {
    return reply(env, chatId, "❌ Please send the thumbnail with its movie caption.");
  }

  const batch = await env.DB.prepare(`
    SELECT id FROM bot_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (!batch) {
    return reply(env, chatId, "⚠️ First send /post to start a batch.");
  }

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM bot_posts WHERE batch_id = ?
  `).bind(batch.id).first();

  if (count.total >= 50) {
    return reply(env, chatId, "⚠️ Maximum 50 posts reached. Send /done.");
  }

  const photos = message.photo;
  const fileId = photos[photos.length - 1].file_id;
  const movieName = extractMovieName(message.caption);

  await env.DB.prepare(`
    INSERT INTO bot_posts (batch_id, file_id, caption, movie_name)
    VALUES (?, ?, ?, ?)
  `).bind(batch.id, fileId, message.caption, movieName).run();

  await reply(
    env,
    chatId,
    `✅ Post ${count.total + 1}/50 added.\n🎬 ${movieName}`
  );
}

async function finishBatch(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  const batch = await env.DB.prepare(`
    SELECT id FROM bot_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (!batch) {
    return reply(env, chatId, "❌ No active batch found. First send /post.");
  }

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM bot_posts WHERE batch_id = ?
  `).bind(batch.id).first();

  if (!count.total) {
    return reply(env, chatId, "❌ Your batch is empty.");
  }

  await reply(
    env,
    chatId,
    `📦 Batch ready!\n\nTotal posts: ${count.total}\n\nDo you want to publish all posts?`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ PUBLISH ALL", callback_data: `publish:${batch.id}` },
            { text: "❌ CANCEL", callback_data: `cancel:${batch.id}` }
          ]
        ]
      }
    }
  );
}

async function cancelBatch(env, message) {
  const userId = String(message.from.id);
  const chatId = String(message.chat.id);

  const batch = await env.DB.prepare(`
    SELECT id FROM bot_batches
    WHERE user_id = ? AND status = 'collecting'
    ORDER BY id DESC LIMIT 1
  `).bind(userId).first();

  if (!batch) {
    return reply(env, chatId, "❌ No active batch to cancel.");
  }

  await env.DB.prepare(`
    UPDATE bot_batches SET status = 'cancelled'
    WHERE id = ?
  `).bind(batch.id).run();

  await reply(env, chatId, "❌ Batch cancelled.");
}

async function publishBatch(env, batchId) {
  const batch = await env.DB.prepare(`
    SELECT chat_id FROM bot_batches WHERE id = ?
  `).bind(batchId).first();

  if (!batch) throw new Error("Batch not found");

  const customRows = await getCustomButtonRows(env);

  const posts = await env.DB.prepare(`
    SELECT file_id, caption, movie_name
    FROM bot_posts WHERE batch_id = ?
    ORDER BY id ASC
  `).bind(batchId).all();

  let successful = 0;
  let failed = 0;

  for (const post of posts.results) {
    const keyboard = {
      inline_keyboard: [
        [{
          text: "📋 Copy Movie Name",
          copy_text: { text: post.movie_name.substring(0, 256) }
        }],
        [
          { text: "👥 Open Group", url: GROUP_LINK },
          { text: "🚀 Search Now", url: BOT_LINK }
        ],
        ...customRows
      ]
    };

    const photoData = {
      photo: post.file_id,
      caption: post.caption,
      reply_markup: keyboard
    };

    let groupOK = false;
    let channelOK = false;

    try {
      await telegram(env, "sendPhoto", {
        chat_id: GROUP_ID,
        ...photoData
      });
      groupOK = true;
    } catch (error) {
      console.log("Group publish error:", error.message);
    }

    try {
      await telegram(env, "sendPhoto", {
        chat_id: CHANNEL_ID,
        ...photoData
      });
      channelOK = true;
    } catch (error) {
      console.log("Channel publish error:", error.message);
    }

    if (groupOK && channelOK) {
      successful++;
    } else {
      failed++;
    }
  }

  const status = failed === 0 ? "completed" : "partial";

  await env.DB.prepare(`
    UPDATE bot_batches SET status = ? WHERE id = ?
  `).bind(status, batchId).run();

  await reply(
    env,
    batch.chat_id,
    `✅ Batch completed!\n\nSuccessful posts: ${successful}\nFailed posts: ${failed}`
  );
}

/* =========================
   CALLBACK HANDLER
========================= */

async function handleCallback(env, ctx, query) {
  const userId = String(query.from.id);
  const callbackData = query.data || "";
  const parts = callbackData.includes("|")
    ? callbackData.split("|")
    : callbackData.split(":");
  const action = parts[0];

  if (action === "publish" || action === "cancel") {
    const batchId = Number((query.data || "").split(":")[1]);

    if (!Number.isInteger(batchId)) return;

    const batch = await env.DB.prepare(`
      SELECT user_id, chat_id, status
      FROM bot_batches WHERE id = ?
    `).bind(batchId).first();

    if (!batch || batch.user_id !== userId) return;

    await telegram(env, "answerCallbackQuery", {
      callback_query_id: query.id
    });

    if (action === "cancel") {
      if (batch.status !== "collecting") {
        return reply(env, batch.chat_id, "⚠️ This batch is already processed.");
      }

      await env.DB.prepare(`
        UPDATE bot_batches SET status = 'cancelled'
        WHERE id = ?
      `).bind(batchId).run();

      return reply(env, batch.chat_id, "❌ Batch cancelled.");
    }

    if (batch.status !== "collecting") {
      return reply(env, batch.chat_id, "⚠️ This batch is already processed.");
    }

    await env.DB.prepare(`
      UPDATE bot_batches SET status = 'publishing'
      WHERE id = ?
    `).bind(batchId).run();

    await reply(env, batch.chat_id, "🚀 Publishing started! Please wait...");

    ctx.waitUntil(
      publishBatch(env, batchId).catch(async error => {
        console.log("Publish error:", error.message);

        await env.DB.prepare(`
          UPDATE bot_batches SET status = 'failed'
          WHERE id = ?
        `).bind(batchId).run();

        await reply(env, batch.chat_id, "❌ Publishing failed. Check Cloudflare Logs.");
      })
    );

    return;
  }

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  if (action === "pick") {
    const [, type, id, mode] = parts;

    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id || "")) return;

    if (mode === "d") {
      return showCategories(env, query.message, type, id, 0);
    }

    return showProviders(env, query.message, type, id);
  }

  if (action === "prov") {
    const [, type, id, providerId] = parts;

    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id || "")) return;

    return showCategories(
      env,
      query.message,
      type,
      id,
      Number(providerId)
    );
  }

  if (action === "art") {
    const [, type, id, category, startIndex, providerId] = parts;

    if (!["movie", "tv"].includes(type)) return;
    if (!/^\d+$/.test(id || "")) return;
    if (!["poster", "backdrop", "logo"].includes(category)) return;

    return showArtwork(env, query.message, type, id, category, 0, Number(parts[5] || 0), "all", ctx);
  }

  if (action === "img") {
    const [, type, id, category, index] = parts;

    if (!["movie", "tv"].includes(type)) return;
    if (!/^\d+$/.test(id || "") || !/^\d+$/.test(index || "")) return;
    if (!["poster", "backdrop", "logo"].includes(category)) return;

    return showArtwork(
      env,
      query.message,
      type,
      id,
      category,
      Number(index),
      Number(parts[5] || 0),
      parts[6] || "all",
      ctx
    );
  }

  if (action === "langs") {
    const [, type, id, providerId] = parts;

    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id || "")) return;

    return showPosterLanguages(
      env, query.message, type, id, Number(providerId || 0)
    );
  }

  if (action === "lang") {
    const [, type, id, language, index, providerId] = parts;

    if (!["movie", "tv"].includes(type)) return;
    if (!/^\d+$/.test(id || "") || !/^\d+$/.test(index || "")) return;
    if (!/^(all|[a-z]{2})$/.test(language || "")) return;

    return showArtwork(
      env,
      query.message,
      type,
      id,
      "poster",
      Number(index),
      Number(providerId || 0),
      language,
      ctx
    );
  }

  if (action === "cats") {
    const [, type, id, providerId] = parts;
    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id || "")) return;
    return showCategories(env, query.message, type, id, Number(providerId || 0));
  }

  if (action === "back") {
    const [, type, id] = parts;

    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id || "")) return;

    return showProviders(env, query.message, type, id);
  }
}

/* =========================
   CLOUDFLARE WORKER
========================= */

let dbInitPromise = null;

async function ensureDB(env) {
  if (!dbInitPromise) {
    dbInitPromise = initDB(env).catch(error => {
      dbInitPromise = null;
      throw error;
    });
  }
  await dbInitPromise;
}

async function cleanupExpiredImages(env) {
  const due = await env.DB.prepare(`
    SELECT id, chat_id, message_id
    FROM auto_delete_messages
    WHERE delete_at <= ?
    ORDER BY delete_at ASC
    LIMIT 50
  `).bind(Date.now()).all();

  for (const item of (due.results || [])) {
    let removeRecord = false;

    try {
      await telegram(env, "deleteMessage", {
        chat_id: item.chat_id,
        message_id: item.message_id
      });
      removeRecord = true;
    } catch (error) {
      const message = String(error.message || "").toLowerCase();
      console.log("Auto-delete Telegram error:", error.message);

      if (
        message.includes("message to delete not found") ||
        message.includes("message can't be deleted") ||
        message.includes("message_id_invalid")
      ) {
        removeRecord = true;
      }
    }

    if (removeRecord) {
      await env.DB.prepare(
        "DELETE FROM auto_delete_messages WHERE id = ?"
      ).bind(item.id).run();
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") {
      return new Response("Copytextbot is running!");
    }

    try {
      if (!env.BOT_TOKEN) {
        console.log("ERROR: BOT_TOKEN is missing");
        return new Response("BOT_TOKEN missing", { status: 500 });
      }

      if (!env.DB) {
        console.log("ERROR: DB binding is missing");
        return new Response("DB binding missing", { status: 500 });
      }

      await ensureDB(env);

      const update = await request.json();

      console.log("BOT DEBUG:", {
        updateKeys: Object.keys(update),
        text: update.message?.text,
        userId: update.message?.from?.id,
        ownerId: OWNER_ID,
        databaseConnected: !!env.DB,
        hasPhoto: !!update.message?.photo,
        hasDocument: !!update.message?.document,
        hasVideo: !!update.message?.video,
        hasCallback: !!update.callback_query
      });

      if (update.callback_query) {
        if (String(update.callback_query.from.id) !== OWNER_ID) {
          console.log("Callback ignored: owner ID mismatch");
          return new Response("OK");
        }

        await handleCallback(env, ctx, update.callback_query);
        return new Response("OK");
      }

      const message = update.message;

      if (!message || !message.from) {
        console.log("No message in update");
        return new Response("OK");
      }

      const text = (message.text || "").trim();
      const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();

      if (command.startsWith("/") && message.chat?.type !== "private") {
        console.log("Command ignored outside private chat:", command);
        return new Response("OK");
      }

      if (String(message.from.id) !== OWNER_ID) {
        console.log("Message ignored: owner ID mismatch", message.from.id);
        return new Response("OK");
      }

      const args = text.substring(text.split(/\s+/)[0].length).trim();

      console.log("COMMAND RECEIVED:", command || "(no text)");

      if (command === "/start") {
        await startBot(env, message);
      } else if (command === "/cmd_list") {
        await showCommandList(env, message);
      } else if (command === "/restart") {
        await requestWorkerRedeploy(env, message);
      } else if (command === "/post") {
        await startBatch(env, message);
      } else if (command === "/done") {
        await finishBatch(env, message);
      } else if (command === "/cancel") {
        await cancelBatch(env, message);
      } else if (command === "/addbutton") {
        await addCustomButton(env, message, args);
      } else if (command === "/buttons") {
        await showCustomButtons(env, message);
      } else if (command === "/removebutton") {
        await removeCustomButton(env, message, args);
      } else if (command === "/rename") {
        await renameFilename(env, message, args);
      } else if (command === "/renamedone") {
        await finishRenameBatch(env, message);
      } else if (command === "/myid") {
        await reply(env, message.chat.id, `Your Telegram ID: ${message.from.id}`);
      } else if (command === "/p" || command === "/tmdb") {
        if (!args) {
          await reply(env, message.chat.id, "❌ Movie name likho.\nExample: /p Avengers");
        } else {
          await searchTitles(env, message.chat.id, args, command === "/tmdb");
        }
      } else if (command === "/y") {
        if (!args) {
          await reply(env, message.chat.id, "❌ YouTube link bhejo.\nExample: /y https://youtu.be/VIDEO_ID");
        } else {
          await sendYoutubeThumbnail(env, message, args);
        }
      } else if (message.document || message.video) {
        const collected = await collectRenameFile(env, message);

        if (!collected && message.document) {
          await renameDocument(env, message);
        }
      } else if (message.photo) {
        await receivePhoto(env, message);
      } else if (text.startsWith("/")) {
        await reply(env, message.chat.id, "❓ Unknown command. Use /start to see commands.");
      }

      return new Response("OK");
    } catch (error) {
      console.log("WEBHOOK ERROR:", error.stack || error.message);

      return new Response("Internal error", { status: 500 });
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      await ensureDB(env);
      await cleanupExpiredImages(env);
    })());
  }
};
