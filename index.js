require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const { Telegraf, Markup } = require('telegraf');
const cron = require('node-cron');
const {
  User,
  Capsule,
  GroupCapsule,
  connectDB,
  getSettings,
  getNextCapsuleNum,
  registerUser,
  exportBackupBuffer
} = require('./db');
const { generateCertificateBuffer } = require('./certificate');
const { registerAdmin } = require('./admin');

const {
  BOT_TOKEN,
  ADMIN_ID = '',
  PORT = '3000',
  TIMEZONE = 'Asia/Tashkent',
  BACKUP_CRON = '55 23 * * *',
  PRESET_1_LABEL = '🌸 3 oydan keyin',
  PRESET_1_MONTHS = '3',
  PRESET_2_LABEL = '☀️ 2027-yil 1-iyun',
  PRESET_2_DATE = '2027-06-01T09:00:00+05:00',
  PRESET_3_LABEL = '🎄 2027-yil 31-dekabr',
  PRESET_3_DATE = '2027-12-31T09:00:00+05:00',
  GROUP_DELIVER_DATE = '2027-01-01T00:01:00+05:00',
  VIP_STARS_PRICE = '15',
  SHARE_TEXT = '2027-yildagi o‘zimga xat qoldirdim! Sen ham sinab ko‘r ⏳'
} = process.env;

if (!BOT_TOKEN || BOT_TOKEN.includes('your_bot_token')) {
  console.error('❌ XATO: .env fayliga haqiqiy BOT_TOKEN ni kiriting!');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
const draftStore = new Map();
const rateLimitMap = new Map();
const pinAttemptMap = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let botReady = false;

// Eski rate-limit va PIN urinishlarini xotiradan tozalash (har 10 daqiqada)
setInterval(() => {
  const now = Date.now();
  for (const [uid, ts] of rateLimitMap.entries()) {
    if (now - ts > 60_000) rateLimitMap.delete(uid);
  }
  for (const [key, info] of pinAttemptMap.entries()) {
    if (info.lockedUntil && now > info.lockedUntil + 60_000) {
      pinAttemptMap.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();

const UZ_MONTHS = [
  'yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun',
  'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'
];

function formatUzDate(dateInput) {
  const d = new Date(dateInput);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  }).formatToParts(d);
  const day = parts.find((p) => p.type === 'day')?.value;
  const monthIdx = Number(parts.find((p) => p.type === 'month')?.value) - 1;
  const year = parts.find((p) => p.type === 'year')?.value;
  return `${day}-${UZ_MONTHS[monthIdx]} ${year}-yil`;
}

// Tanlangan TIMEZONE bo'yicha N oy keyingi 09:00 sanasini hisoblash
function addMonthsAt9AM(monthsToAdd) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year').value);
  const month = Number(parts.find((p) => p.type === 'month').value);
  const day = Number(parts.find((p) => p.type === 'day').value);

  const totalMonths = (year * 12 + (month - 1)) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(day, maxDayInMonth);

  const mm = String(targetMonth).padStart(2, '0');
  const dd = String(targetDay).padStart(2, '0');
  // TIMEZONE (Asia/Tashkent = +05:00) offsetini hisobga olish
  return new Date(`${targetYear}-${mm}-${dd}T09:00:00+05:00`);
}

// Markdown belgilaridan himoya (xavfsizlik)
function escMd(str) {
  return String(str || '').replace(/[_*`\[\]]/g, '\\$&');
}

async function safeAnswerCb(ctx, text, extra) {
  try {
    await ctx.answerCbQuery(text, extra);
  } catch {
    // Muddati o'tgan callback query xatolarini e'tiborsiz qoldirish
  }
}

async function safeEditText(ctx, text, extra) {
  try {
    await ctx.editMessageText(text, extra);
  } catch (err) {
    if (!String(err.message).includes('message is not modified')) {
      console.error('editMessageText xatosi:', err.message);
    }
  }
}

bot.catch((err) => {
  console.error('Telegraf xatosi:', err.message);
});

// Anti-spam / Rate-limit middleware (1.2 soniya cooldown)
bot.use(async (ctx, next) => {
  if (ctx.from?.id && ctx.message) {
    const now = Date.now();
    const last = rateLimitMap.get(ctx.from.id) || 0;
    if (now - last < 1200) return;
    rateLimitMap.set(ctx.from.id, now);
  }
  return next();
});

registerAdmin(bot, formatUzDate);

const PROMPTS = [
  '2026-yilda o‘zingiz bilan faxrlangan eng katta voqea nima bo‘ldi?',
  '2027-yilda qaysi odatdan voz kechib, qaysi yangisini boshlamoqchisiz?',
  '1 yildan keyingi o‘zingizga bitta qisqa maslahat bering.',
  '2027-yil oxirigacha amalga oshirmoqchi bo‘lgan 3 ta asosiy maqsadingiz?',
  'Hozir hayotingizda kimdan eng ko‘p minnatdorsiz?'
];

const MOOD_LIST = [
  '🔥 Motivatsiya',
  '🥹 Soginch',
  '🎯 Maqsad',
  '😂 Hazil'
];

const MAIN_MENU = Markup.keyboard([
  ['✍️ Yangi kapsula', '📦 Kapsulalarim'],
  ['🎁 Do‘stga havola', '💡 Savol ber']
]).resize();

function daysUntil2027() {
  const target = new Date('2027-01-01T00:00:00+05:00');
  const diff = target.getTime() - Date.now();
  return diff <= 0 ? 0 : Math.ceil(diff / (1000 * 60 * 60 * 24));
}

async function checkSub(ctx) {
  const settings = await getSettings();
  if (!settings.channelId) return true;
  try {
    const member = await ctx.telegram.getChatMember(settings.channelId, ctx.from.id);
    return ['creator', 'administrator', 'member'].includes(member.status);
  } catch {
    return true;
  }
}

// Bitta ekranda sana + ixtiyoriy sozlamalar (2 bosqichli tezkor oqim)
function getCapsulePanelKeyboard(draft, settings) {
  const titleLabel = draft.title ? `📝 ${draft.title.slice(0, 12)}` : '📝 Nom';
  const pinLabel = draft.pin ? '🔐 PIN: Bor' : '🔐 PIN';
  const buttons = [
    [
      Markup.button.callback(`🎭 ${draft.mood}`, 'cycle_mood'),
      Markup.button.callback(titleLabel, 'set_title'),
      Markup.button.callback(pinLabel, 'set_pin')
    ],
    [Markup.button.callback(PRESET_1_LABEL, 'date_p1')],
    [Markup.button.callback(PRESET_2_LABEL, 'date_p2')],
    [Markup.button.callback(PRESET_3_LABEL, 'date_p3')],
    [Markup.button.callback('✍️ Boshqa sana kiritish', 'date_custom')]
  ];
  if (settings.test1Min) {
    buttons.push([Markup.button.callback('⚡️ 1 daqiqadan keyin (Test)', 'date_test1m')]);
  }
  buttons.push([Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]);
  return Markup.inlineKeyboard(buttons);
}

function getPanelText(draft) {
  const titleLine = draft.title ? `📝 Nomi: *${escMd(draft.title)}*\n` : '';
  const pinLine = draft.pin ? `🔐 PIN: *O‘rnatilgan*\n` : '';
  return (
    `📦 *Kapsulangiz tayyor!*\n\n` +
    `🎭 Kayfiyat: *${draft.mood}*\n` +
    titleLine +
    pinLine +
    `\n📅 *Ochilish sanasini tanlang* (yoki yuqoridan nom/PIN qo‘shing):`
  );
}

bot.help((ctx) => {
  ctx.reply(
    `📖 *Botdan foydalanish qo‘llanmasi*\n\n` +
    `• Matn, ovoz, rasm, video yoki dumaloq video yuboring — darrov sanani tanlab muhrlang.\n` +
    `• Xohlasangiz o‘sha oynaning o‘zida nom, kayfiyat va 4 xonali PIN-kod qo‘shishingiz mumkin.\n` +
    `• /my — Kutayotgan kapsulalaringiz ro‘yxati va o‘chirish.\n` +
    `• Guruhda /groupcapsule — do‘stlar bilan umumiy Yangi yil kapsulasi yaratish.`,
    { parse_mode: 'Markdown', ...MAIN_MENU }
  );
});

bot.start(async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  await registerUser(ctx.from);
  draftStore.delete(ctx.from.id);

  const payload = ctx.startPayload || '';
  if (payload.startsWith('to_')) {
    const targetId = Number(payload.slice(3));
    if (Number.isInteger(targetId) && targetId > 0 && targetId !== ctx.from.id) {
      draftStore.set(ctx.from.id, { targetUserId: targetId, awaitingMessage: true });
      return ctx.reply(
        `🎁 *Do‘stingizga kelajak kapsulasi!*\n\n` +
        `Yozadigan matn, ovozli xabar yoki dumaloq videoingiz do‘stingizga siz tanlagan kunda yetib boradi.\n\n` +
        `✍️ *Xabaringizni yuboring:*`,
        { parse_mode: 'Markdown', ...MAIN_MENU }
      );
    }
  }

  const totalCount = await Capsule.countDocuments();
  const daysLeft = daysUntil2027();
  const countdownLine = daysLeft > 0 ? `🎄 2027-yilgacha *${daysLeft} kun* qoldi!\n` : '';
  const botUsername = ctx.botInfo?.username || '';
  const inviteLink = botUsername ? `https://t.me/${botUsername}?start=to_${ctx.from.id}` : '';

  await ctx.reply(
    `⏳ *Kelajakdagi O‘zingizga Xat (Time Capsule)*\n\n` +
    countdownLine +
    `2027-yildagi o‘zingizga matn, ovozli xabar, rasm yoki dumaloq video qoldiring.\n` +
    `📦 Jami muhrlangan kapsulalar: *${totalCount} ta*\n\n` +
    `✍️ *Boshlash uchun xabaringizni shu yerga yuboring!*`,
    { parse_mode: 'Markdown', ...MAIN_MENU }
  );

  const quickButtons = [
    [Markup.button.callback('💡 Nima yozsam ekan? (Savol ber)', 'get_prompt')],
    [Markup.button.callback('📦 Mening kapsulalarim', 'open_my')]
  ];
  if (inviteLink) {
    quickButtons.splice(1, 0, [
      Markup.button.switchToChat('🎁 Do‘stlardan kapsula qabul qilish', `Menga 2027-yil uchun sirli xat qoldir! 👉 ${inviteLink}`)
    ]);
  }

  await ctx.reply('Tezkor tugmalar:', Markup.inlineKeyboard(quickButtons));
});

bot.hears('✍️ Yangi kapsula', (ctx) => {
  if (ctx.chat.type !== 'private') return;
  draftStore.delete(ctx.from.id);
  ctx.reply('✍️ Marhamat! Kelajakka yubormoqchi bo‘lgan matn, ovoz, rasm yoki dumaloq videoingizni yuboring:', MAIN_MENU);
});

bot.hears('📦 Kapsulalarim', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  await sendMyCapsules(ctx);
});

bot.hears('🎁 Do‘stga havola', (ctx) => {
  if (ctx.chat.type !== 'private') return;
  const botUsername = ctx.botInfo?.username || '';
  if (!botUsername) {
    return ctx.reply('❗️ Bot username aniqlanmadi, birozdan keyin urinib ko‘ring.', MAIN_MENU);
  }
  const inviteLink = `https://t.me/${botUsername}?start=to_${ctx.from.id}`;
  ctx.reply(
    `🎁 *Do‘stlaringizdan kelajak xati olish uchun havolangiz:*\n\n\`${inviteLink}\`\n\nBu havolani do‘stingizga yuboring — u sizga sirli kapsula qoldira oladi!`,
    { parse_mode: 'Markdown', ...MAIN_MENU }
  );
});

bot.hears('💡 Savol ber', (ctx) => {
  if (ctx.chat.type !== 'private') return;
  const q = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  ctx.reply(`💡 *G‘oya:* ${q}\n\nJavobingizni matn yoki ovozli xabar qilib yuboring!`, {
    parse_mode: 'Markdown',
    ...MAIN_MENU
  });
});

bot.action('get_prompt', async (ctx) => {
  const q = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
  await safeAnswerCb(ctx);
  await ctx.reply(`💡 *G‘oya:* ${q}\n\nJavobingizni matn yoki ovozli xabar qilib yuboring!`, {
    parse_mode: 'Markdown'
  });
});

bot.action('cancel_draft', async (ctx) => {
  draftStore.delete(ctx.from.id);
  await safeAnswerCb(ctx, '❌ Bekor qilindi');
  await safeEditText(ctx, '❌ Amaliyot bekor qilindi. Yangi kapsula uchun xabar yuboring.');
});

async function sendMyCapsules(ctx) {
  const list = await Capsule.find({
    $or: [{ userId: ctx.from.id }, { targetUserId: ctx.from.id }],
    status: { $in: ['pending', 'locked'] }
  }).sort({ deliverAt: 1 }).lean();

  if (list.length === 0) {
    return ctx.reply('📭 Sizda hozircha ochilishini kutayotgan kapsula yo‘q. Yangi xabar yuboring!');
  }

  const buttons = list.map((cap) => {
    const titlePart = cap.title || `#${cap.num}`;
    if (cap.status === 'locked') {
      return [Markup.button.callback(`🔐 ${titlePart} — Ochish (PIN)`, `unlock_${cap._id}`)];
    }
    const lockIcon = cap.pin ? '🔐' : '🔒';
    if (cap.userId !== ctx.from.id) {
      return [Markup.button.callback(`🎁 ${titlePart} — ${formatUzDate(cap.deliverAt)}`, `giftinfo_${cap._id}`)];
    }
    return [Markup.button.callback(`${lockIcon} ${titlePart} — ${formatUzDate(cap.deliverAt)} (🗑 Bekor qilish)`, `delcap_${cap._id}`)];
  });

  await ctx.reply(
    `🔒 *Kutayotgan kapsulalaringiz (${list.length} ta):*\n_(Sir saqlanishi uchun ichki matni ko‘rsatilmaydi)_`,
    {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard(buttons)
    }
  );
}

bot.command('my', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  await sendMyCapsules(ctx);
});

bot.action('open_my', async (ctx) => {
  await safeAnswerCb(ctx);
  await sendMyCapsules(ctx);
});

bot.action(/^giftinfo_(.+)$/, async (ctx) => {
  await safeAnswerCb(ctx, '🎁 Bu sizga do‘stingizdan kelgan sirli kapsula — ochilish sanasini kuting!', { show_alert: true });
});

bot.action(/^delcap_(.+)$/, async (ctx) => {
  const capId = ctx.match[1];
  if (!mongoose.Types.ObjectId.isValid(capId)) {
    return safeAnswerCb(ctx, 'Topilmadi.', { show_alert: true });
  }
  const deleted = await Capsule.findOneAndDelete({
    _id: capId,
    userId: ctx.from.id,
    status: 'pending'
  });
  if (deleted) {
    await safeAnswerCb(ctx, '🗑 Kapsula bekor qilindi.');
    await safeEditText(ctx, '✅ Tanlangan kapsula o‘chirildi. Yana ko‘rish uchun /my bosing.');
  } else {
    await safeAnswerCb(ctx, 'Topilmadi yoki allaqachon yuborilgan.', { show_alert: true });
  }
});

bot.action(/^unlock_(.+)$/, async (ctx) => {
  const capId = ctx.match[1];
  if (!mongoose.Types.ObjectId.isValid(capId)) {
    return safeAnswerCb(ctx, 'Topilmadi.', { show_alert: true });
  }
  draftStore.set(ctx.from.id, { step: 'unlock_pin', capId });
  await safeAnswerCb(ctx);
  await ctx.reply('🔐 Kapsulani ochish uchun 4 xonali PIN-kodni kiriting:', {
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action(/^goal_done_(.+)$/, async (ctx) => {
  await safeAnswerCb(ctx, '🎉 Barakalla!');
  await ctx.editMessageReplyMarkup(undefined).catch(() => {});
  await ctx.reply('🎉 *Tabriklaymiz!* Maqsadingizga erishganingiz bilan faxrlanamiz! Yangi marra uchun yana kapsula yozing ✍️', {
    parse_mode: 'Markdown'
  });
});

bot.action(/^goal_next_(.+)$/, async (ctx) => {
  await safeAnswerCb(ctx);
  await ctx.editMessageReplyMarkup(undefined).catch(() => {});
  await ctx.reply('🔄 *Yangi boshlanish!* Keyingi yil uchun yangi xat yuboring — uni ham xuddi shunday muhrlab qo‘yamiz ⏳', {
    parse_mode: 'Markdown'
  });
});

// Guruh kapsulasi
bot.command('groupcapsule', async (ctx) => {
  if (ctx.chat.type === 'private') return ctx.reply('Bu buyruq faqat guruhlarda ishlaydi!');

  await GroupCapsule.findOneAndUpdate(
    { chatId: ctx.chat.id },
    {
      chatId: ctx.chat.id,
      creatorId: ctx.from.id,
      title: ctx.chat.title || 'Guruh',
      active: true,
      sealed: false,
      sent: false,
      wishes: [],
      deliverAt: new Date(GROUP_DELIVER_DATE)
    },
    { upsert: true }
  );

  ctx.reply(
    `🎄 *Guruh Kapsulasi ochildi!*\n\n` +
    `Barcha guruh a’zolari 2027-yil uchun tilak yozishi mumkin:\n` +
    `👉 \`/tilak Matningiz\`\n\n` +
    `Hamma yozib bo‘lgach, admin yoki kapsulani ochgan kishi \`/sealgroup\` buyrug‘i bilan muhrlaydi.`,
    { parse_mode: 'Markdown' }
  );
});

bot.command('tilak', async (ctx) => {
  if (ctx.chat.type === 'private') return;
  const text = ctx.message.text.replace(/^\/tilak(@\w+)?\s*/, '').trim().slice(0, 200);
  if (!text) return ctx.reply('Misol: `/tilak 2027-yilda hammamizga omad!`', { parse_mode: 'Markdown' });

  const gc = await GroupCapsule.findOne({ chatId: ctx.chat.id, active: true });
  if (!gc) {
    return ctx.reply('Avval guruhda `/groupcapsule` ni ishga tushiring.', { parse_mode: 'Markdown' });
  }

  const author = ctx.from.first_name || 'Azo';
  gc.wishes.push({ author, text });
  await gc.save();

  ctx.reply(`✅ *${escMd(author)}* ning tilagi guruh kapsulasiga qo‘shildi! (Jami: ${gc.wishes.length} ta)`, {
    parse_mode: 'Markdown'
  });
});

bot.command('sealgroup', async (ctx) => {
  if (ctx.chat.type === 'private') return;
  const gc = await GroupCapsule.findOne({ chatId: ctx.chat.id, active: true });
  if (!gc) return ctx.reply('Faol guruh kapsulasi yo‘q.');

  let allowed = gc.creatorId === ctx.from.id;
  if (!allowed) {
    try {
      const m = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
      allowed = ['creator', 'administrator'].includes(m.status);
    } catch {}
  }
  if (!allowed) {
    return ctx.reply('⛔️ Guruh kapsulasini faqat guruh admini yoki uni ochgan kishi muhrlay oladi.');
  }

  if (gc.wishes.length === 0) return ctx.reply('Hali hech kim `/tilak` yozmadi!', { parse_mode: 'Markdown' });

  gc.active = false;
  gc.sealed = true;
  await gc.save();

  ctx.reply(`🔒 *Guruh kapsulasi muhrlandi!* (${gc.wishes.length} ta tilak)\n📬 Ochilish sanasi: *${formatUzDate(gc.deliverAt)}*`, {
    parse_mode: 'Markdown'
  });
});

// Telegram Stars (VIP)
bot.action('buy_vip', async (ctx) => {
  await safeAnswerCb(ctx);
  const stars = Number(VIP_STARS_PRICE) || 15;
  await ctx.replyWithInvoice({
    title: 'VIP Cheksiz Kapsulalar',
    description: 'Istalgancha kelajak kapsulalarini muhrlash imkoniyati',
    payload: `vip_${ctx.from.id}`,
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: 'VIP Cheksiz', amount: stars }]
  });
});

bot.on('pre_checkout_query', (ctx) => ctx.answerPreCheckoutQuery(true));

bot.on('successful_payment', async (ctx) => {
  await User.findOneAndUpdate(
    { telegramId: ctx.from.id },
    { $set: { isVip: true } },
    { upsert: true }
  );
  await ctx.reply('⭐️ *Tabriklaymiz!* Siz VIP maqomini oldingiz — endi cheksiz kapsula qoldirishingiz mumkin!', {
    parse_mode: 'Markdown'
  });
});

// Kontent va bosqichlarni qabul qilish
bot.on(['text', 'voice', 'video_note', 'photo', 'video'], async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  if (ctx.message.text?.startsWith('/')) return;

  await registerUser(ctx.from);

  const isSub = await checkSub(ctx);
  if (!isSub) {
    const settings = await getSettings();
    const channelUrl = `https://t.me/${settings.channelId.replace('@', '')}`;
    return ctx.reply(
      `Kapsulani muhrlash uchun avval kanalimizga obuna bo‘ling:`,
      Markup.inlineKeyboard([
        [Markup.button.url('📢 Kanalga o‘tish', channelUrl)],
        [Markup.button.callback('✅ Obuna bo‘ldim', 'check_sub')]
      ])
    );
  }

  const existing = draftStore.get(ctx.from.id);

  // PIN-kod bilan ochish (Brute-force himoyasi bilan: max 5 urinish -> 5 daqiqa blok)
  if (existing?.step === 'unlock_pin') {
    if (!ctx.message.text) {
      return ctx.reply('❗️ Iltimos, 4 xonali PIN-kodni matn ko‘rinishida kiriting:', {
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    const attemptKey = `${ctx.from.id}_${existing.capId}`;
    const info = pinAttemptMap.get(attemptKey) || { count: 0, lockedUntil: 0 };
    if (Date.now() < info.lockedUntil) {
      return ctx.reply('⏳ Juda ko‘p noto‘g‘ri urinish! 5 daqiqadan keyin qayta urinib ko‘ring.');
    }

    const pinInput = ctx.message.text.trim();
    const cap = mongoose.Types.ObjectId.isValid(existing.capId)
      ? await Capsule.findById(existing.capId)
      : null;
    if (!cap || (cap.targetUserId !== ctx.from.id && cap.userId !== ctx.from.id) || cap.status !== 'locked') {
      draftStore.delete(ctx.from.id);
      return ctx.reply('❌ Kapsula topilmadi yoki allaqachon ochilgan.');
    }
    if (cap.pin !== pinInput) {
      info.count += 1;
      if (info.count >= 5) {
        info.lockedUntil = Date.now() + 5 * 60 * 1000;
        info.count = 0;
        pinAttemptMap.set(attemptKey, info);
        draftStore.delete(ctx.from.id);
        return ctx.reply('🚫 5 marta xato kiritildi. Xavfsizlik uchun 5 daqiqaga bloklandi.');
      }
      pinAttemptMap.set(attemptKey, info);
      return ctx.reply(`❌ PIN-kod noto‘g‘ri! Qolgan urinish: ${5 - info.count}`);
    }

    pinAttemptMap.delete(attemptKey);
    draftStore.delete(ctx.from.id);
    await deliverCapsuleContent(cap, ctx.from.id);
    cap.status = 'sent';
    await cap.save();
    return;
  }

  if (existing?.step === 'awaiting_title') {
    if (!ctx.message.text) {
      return ctx.reply('❗️ Iltimos, kapsula nomini matn ko‘rinishida yuboring:', {
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    existing.title = ctx.message.text.trim().slice(0, 40);
    existing.step = 'panel';
    draftStore.set(ctx.from.id, existing);
    const settings = await getSettings();
    return ctx.reply(getPanelText(existing), {
      parse_mode: 'Markdown',
      ...getCapsulePanelKeyboard(existing, settings)
    });
  }

  if (existing?.step === 'awaiting_pin') {
    if (!ctx.message.text) {
      return ctx.reply('❗️ Iltimos, 4 xonali PIN-kodni raqam bilan yuboring:', {
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    const pinText = ctx.message.text.trim();
    if (!/^\d{4}$/.test(pinText)) {
      return ctx.reply('❗️ Faqat 4 ta raqam kiriting (masalan: `2027`):', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    existing.pin = pinText;
    existing.step = 'panel';
    draftStore.set(ctx.from.id, existing);
    const settings = await getSettings();
    return ctx.reply(getPanelText(existing), {
      parse_mode: 'Markdown',
      ...getCapsulePanelKeyboard(existing, settings)
    });
  }

  if (existing?.awaitingCustomDate) {
    if (!ctx.message.text) {
      return ctx.reply('❗️ Sanani `KK.OO.YYYY` formatida matn qilib yuboring (masalan: `15.08.2027`):', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    const match = ctx.message.text.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (!match) {
      return ctx.reply('❗️ Sanani to‘g‘ri formatda kiriting. Masalan: `15.08.2027`', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    const dayNum = Number(match[1]);
    const monthNum = Number(match[2]);
    const yearNum = Number(match[3]);
    const checkCal = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
    const validCal =
      monthNum >= 1 &&
      monthNum <= 12 &&
      checkCal.getUTCFullYear() === yearNum &&
      checkCal.getUTCMonth() === monthNum - 1 &&
      checkCal.getUTCDate() === dayNum;

    const targetDate = validCal
      ? new Date(`${match[3]}-${match[2]}-${match[1]}T09:00:00+05:00`)
      : new Date('invalid');

    if (Number.isNaN(targetDate.getTime()) || targetDate <= new Date()) {
      return ctx.reply('❗️ Haqiqiy va kelajakdagi sanani kiriting (bugundan keyingi kun).', {
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    return saveCapsule(ctx, existing, targetDate);
  }

  const settings = await getSettings();
  const limit = Number(settings.freeLimit);
  if (limit > 0) {
    const userObj = await User.findOne({ telegramId: ctx.from.id }).lean();
    const pendingCount = await Capsule.countDocuments({
      userId: ctx.from.id,
      status: { $in: ['pending', 'locked'] }
    });

    if (!userObj?.isVip && pendingCount >= limit) {
      return ctx.reply(
        `🔒 Sizda bepul limit (${limit} ta faol kapsula) to‘ldi.\nCheksiz kapsulalar uchun VIP oling:`,
        Markup.inlineKeyboard([
          [Markup.button.callback(`⭐️ VIP Cheksiz (${VIP_STARS_PRICE} Stars)`, 'buy_vip')]
        ])
      );
    }
  }

  const draft = {
    targetUserId: existing?.targetUserId || ctx.from.id,
    moodIdx: 0,
    mood: MOOD_LIST[0],
    title: '',
    pin: '',
    step: 'panel'
  };

  if (ctx.message.text) {
    draft.type = 'text';
    draft.content = ctx.message.text.slice(0, 4000);
  } else if (ctx.message.voice) {
    draft.type = 'voice';
    draft.content = ctx.message.voice.file_id;
  } else if (ctx.message.video_note) {
    draft.type = 'video_note';
    draft.content = ctx.message.video_note.file_id;
  } else if (ctx.message.photo) {
    const bestPhoto = ctx.message.photo.at(-1);
    draft.type = 'photo';
    draft.content = bestPhoto.file_id;
    draft.caption = (ctx.message.caption || '').slice(0, 1000);
  } else if (ctx.message.video) {
    draft.type = 'video';
    draft.content = ctx.message.video.file_id;
    draft.caption = (ctx.message.caption || '').slice(0, 1000);
  } else {
    return;
  }

  draftStore.set(ctx.from.id, draft);

  await ctx.reply(getPanelText(draft), {
    parse_mode: 'Markdown',
    ...getCapsulePanelKeyboard(draft, settings)
  });
});

bot.action('check_sub', async (ctx) => {
  const isSub = await checkSub(ctx);
  if (isSub) {
    await safeAnswerCb(ctx, '✅ Rahmat! Endi xabaringizni yuboring.');
    await ctx.deleteMessage().catch(() => {});
  } else {
    await safeAnswerCb(ctx, '❌ Hali obuna bo‘lmagansiz!', { show_alert: true });
  }
});

bot.action('cycle_mood', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft || !draft.type) return safeAnswerCb(ctx, 'Avval xabar yuboring!', { show_alert: true });

  draft.moodIdx = ((draft.moodIdx || 0) + 1) % MOOD_LIST.length;
  draft.mood = MOOD_LIST[draft.moodIdx];
  draftStore.set(ctx.from.id, draft);

  const settings = await getSettings();
  await safeAnswerCb(ctx, `Kayfiyat: ${draft.mood}`);
  await safeEditText(ctx, getPanelText(draft), {
    parse_mode: 'Markdown',
    ...getCapsulePanelKeyboard(draft, settings)
  });
});

bot.action('set_title', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft || !draft.type) return safeAnswerCb(ctx, 'Avval xabar yuboring!', { show_alert: true });
  draft.step = 'awaiting_title';
  draftStore.set(ctx.from.id, draft);
  await safeAnswerCb(ctx);
  await safeEditText(ctx, '📝 *Kapsula uchun qisqa nom yozing* (masalan: _"2027 maqsadlarim"_):', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action('set_pin', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft || !draft.type) return safeAnswerCb(ctx, 'Avval xabar yuboring!', { show_alert: true });
  draft.step = 'awaiting_pin';
  draftStore.set(ctx.from.id, draft);
  await safeAnswerCb(ctx);
  await safeEditText(ctx, '🔢 *4 xonali PIN-kod yozing* (masalan: `2027`):', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action(/^date_(.+)$/, async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft || !draft.type) return safeAnswerCb(ctx, 'Avval xabar yuboring!', { show_alert: true });

  const choice = ctx.match[1];
  if (choice === 'custom') {
    draft.awaitingCustomDate = true;
    draftStore.set(ctx.from.id, draft);
    await safeAnswerCb(ctx);
    return safeEditText(
      ctx,
      '📅 Sanani `KK.OO.YYYY` formatida yozing (masalan: `01.09.2027`):',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      }
    );
  }

  let targetDate;
  if (choice === 'p1') {
    targetDate = addMonthsAt9AM(Number(PRESET_1_MONTHS) || 3);
  } else if (choice === 'p2') {
    targetDate = new Date(PRESET_2_DATE);
  } else if (choice === 'p3') {
    targetDate = new Date(PRESET_3_DATE);
  } else if (choice === 'test1m') {
    targetDate = new Date(Date.now() + 60 * 1000);
  } else {
    return safeAnswerCb(ctx, 'Noto‘g‘ri tanlov.', { show_alert: true });
  }

  if (Number.isNaN(targetDate.getTime()) || targetDate <= new Date()) {
    return safeAnswerCb(ctx, 'Bu sana o‘tib ketgan! Boshqa sana tanlang.', { show_alert: true });
  }

  await safeAnswerCb(ctx);
  await saveCapsule(ctx, draft, targetDate, true);
});

async function saveCapsule(ctx, draft, targetDate, isEdit = false) {
  const capsuleNum = await getNextCapsuleNum();
  const isGift = Boolean(draft.targetUserId && draft.targetUserId !== ctx.from.id);

  await Capsule.create({
    num: capsuleNum,
    userId: ctx.from.id,
    targetUserId: draft.targetUserId || ctx.from.id,
    senderName: ctx.from.first_name || 'Dostingiz',
    title: draft.title || '',
    pin: draft.pin || '',
    type: draft.type,
    content: draft.content,
    caption: draft.caption || '',
    mood: draft.mood || MOOD_LIST[0],
    deliverAt: targetDate
  });
  draftStore.delete(ctx.from.id);

  const formatted = formatUzDate(targetDate);
  const titleLine = draft.title ? `📝 Nomi: *${escMd(draft.title)}*\n` : '';
  const pinLine = draft.pin ? `🔐 PIN-kod: *O‘rnatilgan*\n` : '';

  const text =
    `🔒 *Kapsula #${capsuleNum} muhrlandi!*\n\n` +
    titleLine +
    `🎭 Kayfiyat: *${draft.mood}*\n` +
    pinLine +
    `📬 Ochilish sanasi: *${formatted}*`;

  const shareMarkup = Markup.inlineKeyboard([
    [Markup.button.switchToChat('📤 Do‘stlarga ham ulashish', SHARE_TEXT)]
  ]);

  if (isEdit) {
    await safeEditText(ctx, text, { parse_mode: 'Markdown', ...shareMarkup });
  } else {
    await ctx.reply(text, { parse_mode: 'Markdown', ...shareMarkup });
  }

  try {
    const buf = await generateCertificateBuffer({
      capsuleNum,
      title: draft.title || '',
      ownerName: ctx.from.first_name || 'Foydalanuvchi',
      moodLabel: draft.mood,
      deliverDate: formatted,
      isGift,
      botUsername: ctx.botInfo?.username || ''
    });
    await ctx.replyWithPhoto(
      { source: buf },
      { caption: '🖼 Stories uchun maxsus sertifikatingiz!' }
    );
  } catch (e) {
    console.error('Sertifikat xatosi:', e.message);
  }
}

async function deliverCapsuleContent(cap, recipient) {
  const createdStr = formatUzDate(cap.createdAt);
  const isGift = cap.targetUserId && cap.targetUserId !== cap.userId;
  const titleLine = cap.title ? `\n📝 *${escMd(cap.title)}*` : '';
  const header = isGift
    ? `🎁 *${escMd(cap.senderName)}* dan sizga _${createdStr}_ kuni qoldirilgan kapsula ochildi!${titleLine}\n🎭 Kayfiyat: ${cap.mood || ''}`
    : `⏳ *O‘tmishdan xabar!*${titleLine}\n_${createdStr}_ kuni (${cap.mood || ''}) kayfiyatida qoldirgan kapsulangiz ochildi:`;

  await bot.telegram.sendMessage(recipient, header, { parse_mode: 'Markdown' });

  if (cap.type === 'text') await bot.telegram.sendMessage(recipient, cap.content);
  else if (cap.type === 'voice') await bot.telegram.sendVoice(recipient, cap.content);
  else if (cap.type === 'video_note') await bot.telegram.sendVideoNote(recipient, cap.content);
  else if (cap.type === 'photo') await bot.telegram.sendPhoto(recipient, cap.content, { caption: cap.caption });
  else if (cap.type === 'video') await bot.telegram.sendVideo(recipient, cap.content, { caption: cap.caption });

  await bot.telegram.sendMessage(
    recipient,
    '✨ Xo‘sh, o‘zingizga qo‘ygan maqsadlar nima bo‘ldi?',
    Markup.inlineKeyboard([
      [
        Markup.button.callback('🎯 Maqsadga erishdim!', `goal_done_${cap._id}`),
        Markup.button.callback('🔄 Keyingi yilga ko‘chirish', `goal_next_${cap._id}`)
      ]
    ])
  );
}

function isPermanentTelegramError(err) {
  const code = err?.response?.error_code;
  return code === 400 || code === 403;
}

let isCronRunning = false;

cron.schedule(
  '* * * * *',
  async () => {
    if (!botReady || isCronRunning) return;
    isCronRunning = true;
    try {
      const now = new Date();
      const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const pendingCaps = await Capsule.find({
        status: 'pending',
        deliverAt: { $lte: windowEnd }
      });

      for (const cap of pendingCaps) {
        const diffMs = cap.deliverAt.getTime() - now.getTime();
        const recipient = cap.targetUserId || cap.userId;

        if (!cap.teaserSent && diffMs > 2 * 60 * 60 * 1000 && diffMs <= 24 * 60 * 60 * 1000) {
          try {
            await bot.telegram.sendMessage(
              recipient,
              `👀 *Ertaga kapsula #${cap.num} ochiladi!*\nIchida nima borligini eslaysizmi?`,
              { parse_mode: 'Markdown' }
            );
            cap.teaserSent = true;
            await cap.save();
          } catch {}
          await sleep(45);
        }

        if (cap.deliverAt > now) continue;

        try {
          if (cap.pin) {
            await bot.telegram.sendMessage(
              recipient,
              `🔐 *Kapsula #${cap.num} yetib keldi!*\nUni ochish uchun PIN-kodni kiriting:`,
              {
                parse_mode: 'Markdown',
                ...Markup.inlineKeyboard([
                  [Markup.button.callback('🔓 PIN kiritish va ochish', `unlock_${cap._id}`)]
                ])
              }
            );
            cap.status = 'locked';
          } else {
            await deliverCapsuleContent(cap, recipient);
            cap.status = 'sent';
          }
          await cap.save();
        } catch (err) {
          console.error(`Xato (${cap._id}):`, err.message);
          if (isPermanentTelegramError(err)) {
            cap.status = 'failed';
            await cap.save();
          }
        }
        await sleep(45);
      }

      const dueGroups = await GroupCapsule.find({
        sealed: true,
        sent: false,
        deliverAt: { $lte: now }
      });

      for (const gc of dueGroups) {
        try {
          const wishLines = gc.wishes.map((w, i) => `${i + 1}. *${escMd(w.author)}:* ${escMd(w.text)}`);
          const header = `🎉 *Yangi yil Guruh Kapsulasi ochildi!*\n\n`;
          let chunk = header;
          for (const line of wishLines) {
            if (chunk.length + line.length + 1 > 3900) {
              await bot.telegram.sendMessage(gc.chatId, chunk, { parse_mode: 'Markdown' });
              chunk = '';
              await sleep(45);
            }
            chunk += (chunk && chunk !== header ? '\n' : '') + line;
          }
          if (chunk) {
            await bot.telegram.sendMessage(gc.chatId, chunk, { parse_mode: 'Markdown' });
          }
          gc.sent = true;
          await gc.save();
        } catch (e) {
          console.error('Guruh kapsulasi xatosi:', e.message);
        }
        await sleep(45);
      }
    } finally {
      isCronRunning = false;
    }
  },
  { timezone: TIMEZONE }
);

cron.schedule(
  BACKUP_CRON,
  async () => {
    if (!botReady) return;
    const firstAdmin = (ADMIN_ID || '').split(',')[0].trim();
    if (!firstAdmin) return;
    try {
      const buf = await exportBackupBuffer();
      await bot.telegram.sendDocument(firstAdmin, {
        source: buf,
        filename: `mongo-backup-${new Date().toISOString().slice(0, 10)}.json`
      });
    } catch (e) {
      console.error('Backup xatosi:', e.message);
    }
  },
  { timezone: TIMEZONE }
);

// Hosting (Render/Railway/Koyeb) health-check uchun HTTP port
const LISTEN_PORT = Number(PORT) || 3000;
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        status: 'ok',
        botReady,
        uptime: Math.floor(process.uptime())
      })
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Time Capsule Bot ishlayapti! ⏳');
});

server.listen(LISTEN_PORT, '0.0.0.0', () => {
  console.log(`🌐 HTTP server 0.0.0.0:${LISTEN_PORT}-portda ishga tushdi`);
});

async function startBot() {
  try {
    await connectDB();
    await bot.launch();
    botReady = true;
    console.log('Time Capsule Bot v3.2 (Tezkor UX + Xavfsizlik + JPEG Sertifikat + HTTP) ishga tushdi!');
  } catch (err) {
    console.error('❌ Botni ishga tushirishda xato:', err.message);
    process.exit(1);
  }
}

startBot();

function shutdown(signal) {
  console.log(`${signal} qabul qilindi, to'xtatilmoqda...`);
  server.close();
  if (botReady) bot.stop(signal);
  mongoose.connection.close().finally(() => process.exit(0));
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
