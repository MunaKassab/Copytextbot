import logging
import re

from telegram import (
    Update,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    CopyTextButton,
)
from telegram.ext import (
    Application,
    CommandHandler,
    MessageHandler,
    CallbackQueryHandler,
    ContextTypes,
    filters,
)

# ================= CONFIGURATION =================

TOKEN = "9198403960:AAECA5TvGJL2F2UTJ5lkoaN8UOKkROzs2gU"

OWNER_ID = 5054224811
CHANNEL_ID = -1005765336378
GROUP_ID = -1002025273561

GROUP_LINK = "https://t.me/Filmeduniya_Bot"
SEARCH_LINK = "https://t.me/Filme_01_Adda_Bot"

MAX_POSTS = 50

# =================================================

logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO,
)

logger = logging.getLogger(__name__)

user_batches = {}


# ================ START COMMAND ==================

async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(
        "👋 Welcome to Filme Duniya Bot!\n\n"
        "📌 Available Commands:\n\n"
        "/start - Welcome to Bot\n"
        "/post - Start 50 Posts Batch\n"
        "/done - Complete and Publish Batch\n"
        "/cancel - Cancel Current Batch"
    )


# ================ MOVIE TITLE ====================

def extract_movie_name(caption):
    if not caption:
        return "Movie"

    # First non-empty caption line
    for line in caption.splitlines():
        name = line.strip()

        if not name:
            continue

        # Remove hashtag and everything after it
        name = name.split("#", 1)[0].strip()

        # Remove trailing emojis and symbols
        name = re.sub(r"[^\w\s.-]+$", "", name).strip()

        # Remove trailing punctuation
        name = name.rstrip(" ._-")

        return name or "Movie"

    return "Movie"


# ================ POST BUTTONS ===================

def movie_buttons(title):
    return InlineKeyboardMarkup([
        [
            InlineKeyboardButton(
                "📋 Copy Movie Name",
                copy_text=CopyTextButton(text=title)
            )
        ],
        [
            InlineKeyboardButton(
                "👥 Open Group",
                url=GROUP_LINK
            ),
            InlineKeyboardButton(
                "🚀 Search Now",
                url=SEARCH_LINK
            )
        ]
    ])


# ================= POST COMMAND ==================

async def post(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_user.id != OWNER_ID:
        return

    user_batches[OWNER_ID] = []

    await update.message.reply_text(
        "✅ Batch Started!\n\n"
        "Send up to 50 photos with captions.\n\n"
        "📌 Each photo will be added separately.\n"
        "When finished, send /done.\n"
        "To cancel, send /cancel."
    )


# ================ RECEIVE PHOTOS =================

async def receive_photo(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE
):
    if update.effective_user.id != OWNER_ID:
        return

    if OWNER_ID not in user_batches:
        return

    batch = user_batches[OWNER_ID]

    if len(batch) >= MAX_POSTS:
        await update.message.reply_text(
            "❌ Maximum 50 posts reached.\nSend /done."
        )
        return

    if not update.message.caption:
        await update.message.reply_text(
            "⚠️ Photo ke saath caption bhi bhejo."
        )
        return

    batch.append({
        "photo": update.message.photo[-1].file_id,
        "caption": update.message.caption,
    })

    await update.message.reply_text(
        f"✅ Post {len(batch)}/50 added."
    )


# ================= DONE COMMAND ==================

async def done(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_user.id != OWNER_ID:
        return

    batch = user_batches.get(OWNER_ID)

    if not batch:
        await update.message.reply_text(
            "❌ No posts found.\nFirst send /post."
        )
        return

    keyboard = InlineKeyboardMarkup([
        [
            InlineKeyboardButton(
                f"🚀 Publish All ({len(batch)})",
                callback_data="publish_all"
            )
        ],
        [
            InlineKeyboardButton(
                "❌ Cancel Batch",
                callback_data="cancel_batch"
            )
        ]
    ])

    await update.message.reply_text(
        "📦 Batch Ready!\n\n"
        f"Total Posts: {len(batch)}\n\n"
        "Publish All dabao ya Cancel karo.",
        reply_markup=keyboard
    )


# ================ PUBLISH / CANCEL ===============

async def batch_buttons(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE
):
    query = update.callback_query

    if query.from_user.id != OWNER_ID:
        await query.answer("Not allowed!", show_alert=True)
        return

    await query.answer()

    if query.data == "cancel_batch":
        user_batches.pop(OWNER_ID, None)

        await query.edit_message_text(
            "❌ Batch Cancelled Successfully."
        )
        return

    if query.data == "publish_all":

        batch = user_batches.get(OWNER_ID, [])

        if not batch:
            await query.edit_message_text(
                "❌ Batch is empty."
            )
            return

        user_batches.pop(OWNER_ID, None)

        await query.edit_message_text(
            f"⏳ Publishing {len(batch)} posts...\nPlease wait."
        )

        success = 0
        failed = 0

        for item in batch:

            title = extract_movie_name(item["caption"])
            markup = movie_buttons(title)

            try:
                await context.bot.send_photo(
                    chat_id=GROUP_ID,
                    photo=item["photo"],
                    caption=item["caption"],
                    reply_markup=markup
                )

                await context.bot.send_photo(
                    chat_id=CHANNEL_ID,
                    photo=item["photo"],
                    caption=item["caption"],
                    reply_markup=markup
                )

                success += 1

            except Exception:
                failed += 1
                logger.exception("Failed to publish a post")

        await context.bot.send_message(
            chat_id=OWNER_ID,
            text=(
                "✅ Batch completed!\n\n"
                f"Successful posts: {success}\n\n"
                f"Failed posts: {failed}"
            )
        )


# ================= CANCEL COMMAND ================

async def cancel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_user.id != OWNER_ID:
        return

    user_batches.pop(OWNER_ID, None)

    await update.message.reply_text(
        "❌ Batch cancelled successfully."
    )


# ================ TELEGRAM MENU ==================

async def post_init(application: Application):
    await application.bot.set_my_commands([
        ("start", "Welcome to Bot"),
        ("post", "Start up to 50 movie posts"),
        ("done", "Complete and publish batch"),
        ("cancel", "Cancel current batch"),
    ])


# ================= MAIN BOT ======================

def main():

    app = (
        Application.builder()
        .token(TOKEN)
        .post_init(post_init)
        .build()
    )

    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("post", post))
    app.add_handler(CommandHandler("done", done))
    app.add_handler(CommandHandler("cancel", cancel))

    app.add_handler(
        MessageHandler(filters.PHOTO, receive_photo)
    )

    app.add_handler(
        CallbackQueryHandler(batch_buttons)
    )

    print("✅ Filme Duniya Bot is running...")

    app.run_polling()


if __name__ == "__main__":
    main()



