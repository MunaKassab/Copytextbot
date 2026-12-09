
// buttons.js
// Custom buttons manager for Filme Duniya Bot

export async function initButtons(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS custom_buttons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      url TEXT NOT NULL
    )
  `).run();
}

export async function handleButtonCommand(
  env,
  message,
  command,
  telegram
) {
  const chatId = message.chat.id;
  const args = (message.text || "")
    .replace(/^\/\w+(?:@\w+)?\s*/, "")
    .trim();

  await initButtons(env);

  if (command === "/addbutton") {
    const parts = args.split("|");

    if (parts.length < 2) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "Format:\n/addbutton Button Name | https://example.com"
      });
    }

    const label = parts[0].trim();
    const url = parts.slice(1).join("|").trim();

    try {
      const parsed = new URL(url);
      if (!["https:", "http:"].includes(parsed.protocol)) {
        throw new Error("Invalid URL");
      }
    } catch {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "❌ Valid HTTP/HTTPS link dein."
      });
    }

    if (!label || label.length > 64) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "❌ Button name 1 se 64 characters ka hona chahiye."
      });
    }

    await env.DB.prepare(
      "INSERT INTO custom_buttons (label, url) VALUES (?, ?)"
    ).bind(label, url).run();

    return telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `✅ Button added!\n\n${label}`
    });
  }

  if (command === "/buttons") {
    const result = await env.DB.prepare(
      "SELECT id, label, url FROM custom_buttons ORDER BY id"
    ).all();

    if (!result.results.length) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "Abhi koi custom button nahi hai."
      });
    }

    const list = result.results.map(
      b => `${b.id}. ${b.label}\n${b.url}`
    ).join("\n\n");

    return telegram(env, "sendMessage", {
      chat_id: chatId,
      text: "🔘 Your Custom Buttons:\n\n" + list
    });
  }

  if (command === "/removebutton") {
    if (!args) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "Use: /removebutton ID\nExample: /removebutton 2"
      });
    }

    const item = /^\d+$/.test(args)
      ? await env.DB.prepare(
          "SELECT id, label FROM custom_buttons WHERE id = ?"
        ).bind(Number(args)).first()
      : await env.DB.prepare(
          "SELECT id, label FROM custom_buttons WHERE lower(label) = lower(?)"
        ).bind(args).first();

    if (!item) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "❌ Button nahi mila. /buttons check karo."
      });
    }

    await env.DB.prepare(
      "DELETE FROM custom_buttons WHERE id = ?"
    ).bind(item.id).run();

    return telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `🗑 Removed: ${item.label}`
    });
  }

  if (command === "/rename") {
    if (!args) {
      return telegram(env, "sendMessage", {
        chat_id: chatId,
        text: "Use: /rename My_Movie_Name.mkv"
      });
    }

    const renamed = args.replace(/_/g, " ").trim();

    return telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `✅ New name:\n${renamed}`
    });
  }
}

export async function getCustomButtonRows(env) {
  await initButtons(env);

  const result = await env.DB.prepare(
    "SELECT label, url FROM custom_buttons ORDER BY id"
  ).all();

  // Keep existing buttons intact.
  // Append custom buttons after existing buttons.
  return result.results.slice(0, 97).map(button => [
    {
      text: button.label,
      url: button.url
    }
  ]);
}
