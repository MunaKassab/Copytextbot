
const OWNER_ID = "5054224811";
const CHANNEL_ID = "-1005765336378";
const GROUP_ID = "-1002025273561";

const GROUP_LINK = "https://t.me/Filmeduniya_Bot";
const BOT_LINK = "https://t.me/Filme_01_Adda_Bot";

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

async function startBot(env, message) {
  try {
    await telegram(env, "setMyCommands", {
      commands: [
        { command: "start", description: "Welcome" },
        { command: "post", description: "Start movie batch" },
        { command: "done", description: "Finish movie batch" },
        { command: "cancel", description: "Cancel movie batch" },
        { command: "myid", description: "Show my ID" },
        { command: "addbutton", description: "Add custom button" },
        { command: "buttons", description: "Show custom buttons" },
        { command: "removebutton", description: "Remove custom button" },
        { command: "rename", description: "Start rename batch" },
        { command: "renamedone", description: "Finish rename batch" }
      ]
    });
  } catch (error) {
    console.log("Command menu error:", error.message);
  }

  await reply(
    env,
    message.chat.id,
    "Welcome to Filme Duniya Bot! 🎬\n\n" +
    "/post - Start posting\n" +
    "/done - Finish movie batch\n" +
    "/cancel - Cancel movie batch\n" +
    "/myid - Show your ID\n" +
    "/addbutton Name | Link - Add button\n" +
    "/buttons - Show buttons\n" +
    "/removebutton ID - Remove button\n" +
    "/rename - Start rename batch\n" +
    "/renamedone - Finish rename batch"
  );
}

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

  const posts = await env.DB.prepare(`
    SELECT file_id, caption, movie_name
    FROM bot_posts WHERE batch_id = ?
    ORDER BY id ASC
  `).bind(batchId).all();

  let successful = 0;
  let failed = 0;

  const customRows = await getCustomButtonRows(env);

  for (const post of posts.results) {
    const keyboard = {
      inline_keyboard: [
        [
          {
            text: "📋 Copy Movie Name",
            copy_text: { text: post.movie_name.substring(0, 256) }
          }
        ],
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

    if (groupOK && channelOK) successful++;
    else failed++;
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

async function handleCallback(env, ctx, query) {
  const userId = String(query.from.id);

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  const [action, idText] = (query.data || "").split(":");
  const batchId = Number(idText);

  if (!Number.isInteger(batchId)) return;

  const batch = await env.DB.prepare(`
    SELECT user_id, chat_id, status
    FROM bot_batches WHERE id = ?
  `).bind(batchId).first();

  if (!batch || batch.user_id !== userId) return;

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

  if (action === "publish") {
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

      await initDB(env);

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
          return new Response("OK");
        }

        await handleCallback(env, ctx, update.callback_query);
        return new Response("OK");
      }

      const message = update.message;

      if (!message || !message.from) return new Response("OK");

      if (String(message.from.id) !== OWNER_ID) {
        console.log("Message ignored: owner ID mismatch", message.from.id);
        return new Response("OK");
      }

      const text = (message.text || "").trim();
      const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();
      const args = text.replace(/^\/\w+(?:@\w+)?\s*/, "").trim();

      console.log("COMMAND RECEIVED:", command || "(no text)");

      if (command === "/start") {
        await startBot(env, message);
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
      } else if (message.photo) {
        await receivePhoto(env, message);
      } else if (message.document || message.video) {
        const collected = await collectRenameFile(env, message);

        if (!collected && message.document) {
          await renameDocument(env, message);
        }
      } else if (text.startsWith("/")) {
        await reply(env, message.chat.id, "❓ Unknown command. Use /start to see commands.");
      }

      return new Response("OK");
    } catch (error) {
      console.log("WEBHOOK ERROR:", error.stack || error.message);
      return new Response("Internal error", { status: 500 });
    }
  }
};
