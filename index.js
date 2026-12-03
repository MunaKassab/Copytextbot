export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Copytextbot is running!");
    }

    const update = await request.json();
    const message = update.message;

    if (message?.text === "/start") {
      await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: message.chat.id,
          text: "Welcome to Filme Duniya Bot! 🎬"
        })
      });
    }

    return new Response("OK");
  }
};
