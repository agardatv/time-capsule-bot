const { Markup } = require('telegraf');
const { User, Capsule, GroupCapsule, getSettings, exportBackupBuffer } = require('./db');

const adminState = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isAdmin(userId) {
  const raw = process.env.ADMIN_ID || '';
  const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return ids.includes(String(userId));
}

function getAdminKeyboard(settings) {
  const testIcon = settings.test1Min ? '🟢' : '🔴';
  const chText = settings.channelId ? settings.channelId : 'O‘chirilgan';
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('📊 Statistika', 'adm_stats'),
      Markup.button.callback('⏳ Yaqin kapsulalar', 'adm_upcoming')
    ],
    [
      Markup.button.callback('📣 Broadcast (Xabar)', 'adm_broadcast'),
      Markup.button.callback('🎁 VIP berish/olish', 'adm_vip')
    ],
    [
      Markup.button.callback(`📢 Kanal: ${chText}`, 'adm_channel'),
      Markup.button.callback(`${testIcon} 1-daq Test`, 'adm_toggle_test')
    ],
    [
      Markup.button.callback(`🔒 Bepul limit: ${settings.freeLimit}`, 'adm_limit'),
      Markup.button.callback('💾 Backup (JSON)', 'adm_backup')
    ]
  ]);
}

function registerAdmin(bot, formatUzDate) {
  bot.command('admin', async (ctx) => {
    if (ctx.chat.type !== 'private' || !isAdmin(ctx.from.id)) return;
    adminState.delete(ctx.from.id);
    const settings = await getSettings();
    await ctx.reply('🛠 *Admin Panel*\nKerakli bo‘limni tanlang:', {
      parse_mode: 'Markdown',
      ...getAdminKeyboard(settings)
    });
  });

  bot.action('adm_back', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    adminState.delete(ctx.from.id);
    const settings = await getSettings();
    await ctx.answerCbQuery();
    await ctx.editMessageText('🛠 *Admin Panel*\nKerakli bo‘limni tanlang:', {
      parse_mode: 'Markdown',
      ...getAdminKeyboard(settings)
    });
  });

  bot.action('adm_stats', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    const [usersCount, vipCount, totalCaps, pending, sent, failed, groupCount] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ isVip: true }),
      Capsule.countDocuments(),
      Capsule.countDocuments({ status: { $in: ['pending', 'locked'] } }),
      Capsule.countDocuments({ status: 'sent' }),
      Capsule.countDocuments({ status: 'failed' }),
      GroupCapsule.countDocuments()
    ]);

    await ctx.answerCbQuery();
    await ctx.editMessageText(
      `📊 *Bot Statistikasi (MongoDB)*\n\n` +
      `👥 Foydalanuvchilar: *${usersCount}* (VIP: *${vipCount}*)\n` +
      `📦 Jami kapsulalar: *${totalCaps}*\n` +
      `⏳ Kutayotgan: *${pending}*\n` +
      `✅ Yuborilgan: *${sent}*\n` +
      `❌ Xato/Bloklangan: *${failed}*\n` +
      `👨‍👩‍👧‍👦 Guruh kapsulalari: *${groupCount}*`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Orqaga', 'adm_back')]])
      }
    );
  });

  bot.action('adm_upcoming', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    const upcoming = await Capsule.find({ status: 'pending' })
      .sort({ deliverAt: 1 })
      .limit(8)
      .lean();

    let text = '⏳ *Eng yaqin ochiladigan kapsulalar:*\n\n';
    if (upcoming.length === 0) {
      text += 'Hozircha kutayotgan kapsula yo‘q.';
    } else {
      upcoming.forEach((c, i) => {
        text += `${i + 1}. #${c.num} | \`${c.userId}\` | ${c.type} | ${formatUzDate(c.deliverAt)}\n`;
      });
    }

    await ctx.answerCbQuery();
    await ctx.editMessageText(text, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Orqaga', 'adm_back')]])
    });
  });

  bot.action('adm_toggle_test', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    const settings = await getSettings();
    settings.test1Min = !settings.test1Min;
    await settings.save();
    await ctx.answerCbQuery(settings.test1Min ? '🟢 1 daqiqalik test yoqildi' : '🔴 1 daqiqalik test o‘chirildi');
    await ctx.editMessageReplyMarkup(getAdminKeyboard(settings).reply_markup);
  });

  bot.action('adm_backup', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    await ctx.answerCbQuery('💾 Tayyorlanmoqda...');
    const buf = await exportBackupBuffer();
    await ctx.replyWithDocument({
      source: buf,
      filename: `mongo-backup-${new Date().toISOString().slice(0, 10)}.json`
    });
  });

  bot.action('adm_broadcast', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    adminState.set(ctx.from.id, { mode: 'broadcast' });
    await ctx.answerCbQuery();
    await ctx.editMessageText(
      '📣 *Ommaviy xabar (Broadcast)*\n\nBarcha foydalanuvchilarga yuboriladigan xabarni (matn, rasm, video yoki ovoz) shu yerga yuboring:',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'adm_back')]])
      }
    );
  });

  bot.action('adm_vip', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    adminState.set(ctx.from.id, { mode: 'vip' });
    await ctx.answerCbQuery();
    await ctx.editMessageText(
      '🎁 *VIP berish yoki olish*\n\nFoydalanuvchining Telegram ID raqamini yuboring:',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'adm_back')]])
      }
    );
  });

  bot.action('adm_channel', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    adminState.set(ctx.from.id, { mode: 'channel' });
    await ctx.answerCbQuery();
    await ctx.editMessageText(
      '📢 *Majburiy obuna kanali*\n\nKanal username ni yuboring (masalan: `@kanalingiz`) yoki o‘chirish uchun `off` deb yozing:',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'adm_back')]])
      }
    );
  });

  bot.action('adm_limit', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery();
    adminState.set(ctx.from.id, { mode: 'limit' });
    await ctx.answerCbQuery();
    await ctx.editMessageText(
      '🔒 *Bepul kapsula limiti*\n\nYangi son kiriting (cheksiz qilish uchun `0` yozing):',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'adm_back')]])
      }
    );
  });

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !isAdmin(ctx.from?.id)) return next();

    const state = adminState.get(ctx.from.id);
    if (!state || ctx.callbackQuery) return next();
    if (ctx.message?.text?.startsWith('/')) {
      adminState.delete(ctx.from.id);
      return next();
    }

    const settings = await getSettings();

    if (state.mode === 'broadcast' && ctx.message) {
      adminState.delete(ctx.from.id);
      const users = await User.find({}, { telegramId: 1 }).lean();
      let ok = 0;
      let fail = 0;
      await ctx.reply(`📣 ${users.length} ta foydalanuvchiga yuborilmoqda...`);

      for (const u of users) {
        try {
          await ctx.telegram.copyMessage(u.telegramId, ctx.chat.id, ctx.message.message_id);
          ok++;
        } catch {
          fail++;
        }
        await sleep(45); // Telegram 429 limitidan himoya
      }
      return ctx.reply(`✅ Broadcast tugadi!\nYuborildi: *${ok}*\nXato/Blok: *${fail}*`, {
        parse_mode: 'Markdown',
        ...getAdminKeyboard(settings)
      });
    }

    if (state.mode === 'vip' && ctx.message?.text) {
      adminState.delete(ctx.from.id);
      const targetId = Number(ctx.message.text.trim());
      const user = await User.findOne({ telegramId: targetId });
      if (!user) {
        return ctx.reply('❌ Bunday ID li foydalanuvchi bazada topilmadi.', getAdminKeyboard(settings));
      }
      user.isVip = !user.isVip;
      await user.save();
      const statusText = user.isVip ? '⭐️ VIP berildi' : '🔓 VIP olib tashlandi';
      return ctx.reply(`✅ \`${targetId}\` — ${statusText}`, {
        parse_mode: 'Markdown',
        ...getAdminKeyboard(settings)
      });
    }

    if (state.mode === 'channel' && ctx.message?.text) {
      adminState.delete(ctx.from.id);
      const val = ctx.message.text.trim();
      settings.channelId = val.toLowerCase() === 'off' ? '' : val;
      await settings.save();
      return ctx.reply(
        `✅ Kanal yangilandi: *${settings.channelId || 'O‘chirilgan'}*`,
        { parse_mode: 'Markdown', ...getAdminKeyboard(settings) }
      );
    }

    if (state.mode === 'limit' && ctx.message?.text) {
      adminState.delete(ctx.from.id);
      const num = Number(ctx.message.text.trim());
      if (Number.isNaN(num) || num < 0) {
        return ctx.reply('❗️ 0 yoki musbat son kiriting.', getAdminKeyboard(settings));
      }
      settings.freeLimit = num;
      await settings.save();
      return ctx.reply(`✅ Bepul limit *${num}* ga o‘zgartirildi.`, {
        parse_mode: 'Markdown',
        ...getAdminKeyboard(settings)
      });
    }

    return next();
  });
}

module.exports = { registerAdmin };
