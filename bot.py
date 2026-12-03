
const OWNER_ID = 5054224811;
const CHANNEL_ID = -1005765336378;
const GROUP_ID = -1002025273561;

const GROUP_LINK = "https://t.me/Filmeduniya_Bot";
const SEARCH_LINK = "https://t.me/Filme_01_Adda_Bot";

const MAX_POSTS = 50;

async function telegram(env, method, data = {}) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(result.description || "Telegram API error");
  }

  return result.result;
}

async function initializeDB(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS bot_batches (
      owner_id INTEGER PRIMARY KEY,
      status TEXT NOT NULL
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS bot_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      photo TEXT NOT NULL,
      caption TEXT NOT NULL
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS processed_updates (
      update_id INTEGER PRIMARY KEY
    )
  `).run();
}

function extractMovieName(caption) {
  if (!caption) return "Movie";

  for (const line of caption.split("\n")) {
    let name = line.trim();

    if (!name) continue;

    name = name.split("#")[0].trim();

    name = name.replace(/[^\p{L}\p{N}_\s.-]+$/u, "").trim();

    name = name.replace(/[ ._-]+$/, "");

    return name || "Movie";
  }

  return "Movie";
}

function movieButtons(title) {
  return {
    inline_keyboard: [
      [
        {
          text: "📋 Copy Movie Name",
          copy_text: { text: title }
        }
      ],
      [
        {
          text: "👥 Open Group",
          url: GROUP_LINK
        },
        {
          text: "🚀 Search Now",
          url: SEARCH_LINK
        }
      ]
    ]
  };
}

async function sendMessage(env, chatId, text, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...extra
  });
}

async function start(env, chatId) {
  await telegram(env, "setMyCommands", {
    commands: [
      { command: "start", description: "Welcome to Bot" },
      { command: "post", description: "Start up to 50 movie posts" },
      { command: "done", description: "Complete and publish batch" },
      { command: "cancel", description: "Cancel current batch" }
    ]
  });

  await sendMessage(
    env,
    chatId,
    "👋 Welcome to Filme Duniya Bot!\n\n" +
    "📌 Available Commands:\n\n" +
    "/start - Welcome to Bot\n" +
    "/post - Start 50 Posts Batch\n" +
    "/done - Complete and Publish Batch\n" +
    "/cancel - Cancel Current Batch"
  );
}

async function post(env, chatId) {
  await env.DB.prepare(`
    INSERT INTO bot_batches (owner_id, status)
    VALUES (?, 'collecting')
    ON CONFLICT(owner_id)
    DO UPDATE SET status = 'collecting'
  `).bind(OWNER_ID).run();

  await env.DB.prepare(`
    DELETE FROM bot_posts WHERE owner_id = ?
  `).bind(OWNER_ID).run();

  await sendMessage(
    env,
    chatId,
    "✅ Batch Started!\n\n" +
    "Send up to 50 photos with captions.\n\n" +
    "📌 Each photo will be added separately.\n" +
    "When finished, send /done.\n" +
    "To cancel, send /cancel."
  );
}

async function receivePhoto(env, message) {
  const batch = await env.DB.prepare(`
    SELECT status FROM bot_batches WHERE owner_id = ?
  `).bind(OWNER_ID).first();

  if (!batch || batch.status !== "collecting") return;

  if (!message.caption) {
    await sendMessage(
      env,
      message.chat.id,
      "⚠️ Photo ke saath caption bhi bhejo."
    );
    return;
  }

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM bot_posts WHERE owner_id = ?
  `).bind(OWNER_ID).first();

  if (count.total >= MAX_POSTS) {
    await sendMessage(
      env,
      message.chat.id,
      "❌ Maximum 50 posts reached.\nSend /done."
    );
    return;
  }

  const photo = message.photo[message.photo.length - 1].file_id;

  await env.DB.prepare(`
    INSERT INTO bot_posts (owner_id, photo, caption)
    VALUES (?, ?, ?)
  `).bind(OWNER_ID, photo, message.caption).run();

  await sendMessage(
    env,
    message.chat.id,
    `✅ Post ${count.total + 1}/50 added.`
  );
}

async function done(env, chatId) {
  const batch = await env.DB.prepare(`
    SELECT status FROM bot_batches WHERE owner_id = ?
  `).bind(OWNER_ID).first();

  if (!batch || batch.status !== "collecting") {
    await sendMessage(
      env,
      chatId,
      "❌ No active batch found.\nFirst send /post."
    );
    return;
  }

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM bot_posts WHERE owner_id = ?
  `).bind(OWNER_ID).first();

  if (!count.total) {
    await sendMessage(
      env,
      chatId,
      "❌ No posts found.\nFirst send /post."
    );
    return;
  }

  await env.DB.prepare(`
    UPDATE bot_batches SET status = 'ready'
    WHERE owner_id = ?
  `).bind(OWNER_ID).run();

  await sendMessage(
    env,
    chatId,
    `📦 Batch Ready!\n\nTotal Posts: ${count.total}\n\nPublish All dabao ya Cancel karo.`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: `🚀 Publish All (${count.total})`,
              callback_data: "publish_all"
            }
          ],
          [
            {
              text: "❌ Cancel Batch",
              callback_data: "cancel_batch"
            }
          ]
        ]
      }
    }
  );
}

async function cancel(env, chatId) {
  await env.DB.prepare(`
    DELETE FROM bot_posts WHERE owner_id = ?
  `).bind(OWNER_ID).run();

  await env.DB.prepare(`
    DELETE FROM bot_batches WHERE owner_id = ?
  `).bind(OWNER_ID).run();

  await sendMessage(
    env,
    chatId,
    "❌ Batch cancelled successfully."
  );
}

async function callback(env, query) {
  if (query.from.id !== OWNER_ID) {
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: query.id,
      text: "Not allowed!",
      show_alert: true
    });
    return;
  }

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  const owner = OWNER_ID;

  if (query.data === "cancel_batch") {
    await cancel(env, owner);

    await telegram(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "❌ Batch Cancelled Successfully."
    });

    return;
  }

  if (query.data !== "publish_all") return;

  const batch = await env.DB.prepare(`
    SELECT status FROM bot_batches WHERE owner_id = ?
  `).bind(owner).first();

  if (!batch || batch.status !== "ready") {
    await telegram(env, "editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: "❌ Batch is empty or already processed."
    });
    return;
  }

  await env.DB.prepare(`
    UPDATE bot_batches SET status = 'publishing'
    WHERE owner_id = ?
  `).bind(owner).run();

  const posts = await env.DB.prepare(`
    SELECT photo, caption FROM bot_posts
    WHERE owner_id = ? ORDER BY id
  `).bind(owner).all();

  await telegram(env, "editMessageText", {
    chat_id: query.message.chat.id,
    message_id: query.message.message_id,
    text: `⏳ Publishing ${posts.results.length} posts...\nPlease wait.`
  });

  let success = 0;
  let failed = 0;

  for (const item of posts.results) {
    try {
      const title = extractMovieName(item.caption);

      const payload = {
        photo: item.photo,
        caption: item.caption,
        reply_markup: movieButtons(title)
      };

      await telegram(env, "sendPhoto", {
        chat_id: GROUP_ID,
        ...payload
      });

      await telegram(env, "sendPhoto", {
        chat_id: CHANNEL_ID,
        ...payload
      });

      success++;
    } catch (error) {
      failed++;
      console.error("Publishing failed:", error.message);
    }
  }

  await env.DB.prepare(`
    DELETE FROM bot_posts WHERE owner_id = ?
  `).bind(owner).run();

  await env.DB.prepare(`
    DELETE FROM bot_batches WHERE owner_id = ?
  `).bind(owner).run();

  await sendMessage(
    env,
    owner,
    "✅ Batch completed!\n\n" +
    `Successful posts: ${success}\n\n` +
    `Failed posts: ${failed}`
  );
}

async function handleUpdate(env, update) {
  if (update.callback_query) {
    await callback(env, update.callback_query);
    return;
  }

  const message = update.message;

  if (!message || !message.from) return;

  const userId = message.from.id;
  const chatId = message.chat.id;

  if (userId !== OWNER_ID) return;

  if (message.text) {
    const command = message.text.trim().split(/\s+/)[0]
      .split("@")[0];

    switch (command) {
      case "/start":
        await start(env, chatId);
        return;

      case "/post":
        await post(env, chatId);
        return;

      case "/done":
        await done(env, chatId);
        return;

      case "/cancel":
        await cancel(env, chatId);
        return;
    }
  }

  if (message.photo) {
    await receivePhoto(env, message);
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Filme Duniya Bot is running!", {
        status: 200
      });
    }

    if (!env.BOT_TOKEN || !env.DB) {
      return new Response("Missing BOT_TOKEN or DB binding", {
        status: 500
      });
    }

    try {
      await initializeDB(env.DB);

      const update = await request.json();

      if (update.update_id !== undefined) {
        const result = await env.DB.prepare(`
          INSERT OR IGNORE INTO processed_updates (update_id)
          VALUES (?)
        `).bind(update.update_id).run();

        if (result.meta.changes === 0) {
          return new Response("Duplicate update", { status: 200 });
        }
      }

      await handleUpdate(env, update);

      return new Response("OK", { status: 200 });

    } catch (error) {
      console.error("Worker error:", error);

      return new Response("Internal error", { status: 500 });
    }
  }
};
      
