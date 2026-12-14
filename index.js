require('dotenv').config();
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

const bot = new Telegraf(BOT_TOKEN);
const draftStore = new Map();
const rateLimitMap = new Map();
const pinAttemptMap = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// Markdown belgilaridan himoya (xavfsizlik)
function escMd(str) {
  return String(str || '').replace(/[_*`\[\]]/g, '\\$&');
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
    if (targetId && targetId !== ctx.from.id) {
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
  const inviteLink = `https://t.me/${botUsername}?start=to_${ctx.from.id}`;

  await ctx.reply(
    `⏳ *Kelajakdagi O‘zingizga Xat (Time Capsule)*\n\n` +
    countdownLine +
    `2027-yildagi o‘zingizga matn, ovozli xabar, rasm yoki dumaloq video qoldiring.\n` +
    `📦 Jami muhrlangan kapsulalar: *${totalCount} ta*\n\n` +
    `✍️ *Boshlash uchun xabaringizni shu yerga yuboring!*`,
    { parse_mode: 'Markdown', ...MAIN_MENU }
  );

  await ctx.reply('Tezkor tugmalar:', {
    ...Markup.inlineKeyboard([
      [Markup.button.callback('💡 Nima yozsam ekan? (Savol ber)', 'get_prompt')],
      [Markup.button.switchToChat('🎁 Do‘stlardan kapsula qabul qilish', `Menga 2027-yil uchun sirli xat qoldir! 👉 ${inviteLink}`)],
      [Markup.button.callback('📦 Mening kapsulalarim', 'open_my')]
    ])
  });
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
  await ctx.answerCbQuery();
  await ctx.reply(`💡 *G‘oya:* ${q}\n\nJavobingizni matn yoki ovozli xabar qilib yuboring!`, {
    parse_mode: 'Markdown'
  });
});

bot.action('cancel_draft', async (ctx) => {
  draftStore.delete(ctx.from.id);
  await ctx.answerCbQuery('❌ Bekor qilindi');
  await ctx.editMessageText('❌ Amaliyot bekor qilindi. Yangi kapsula uchun xabar yuboring.');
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
  await ctx.answerCbQuery();
  await sendMyCapsules(ctx);
});

bot.action(/^delcap_(.+)$/, async (ctx) => {
  const deleted = await Capsule.findOneAndDelete({ _id: ctx.match[1], userId: ctx.from.id });
  if (deleted) {
    await ctx.answerCbQuery('🗑 Kapsula bekor qilindi.');
    await ctx.editMessageText('✅ Tanlangan kapsula o‘chirildi. Yana ko‘rish uchun /my bosing.');
  } else {
    await ctx.answerCbQuery('Topilmadi.', { show_alert: true });
  }
});

bot.action(/^unlock_(.+)$/, async (ctx) => {
  draftStore.set(ctx.from.id, { step: 'unlock_pin', capId: ctx.match[1] });
  await ctx.answerCbQuery();
  await ctx.reply('🔐 Kapsulani ochish uchun 4 xonali PIN-kodni kiriting:', {
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action(/^goal_done_(.+)$/, async (ctx) => {
  await ctx.answerCbQuery('🎉 Barakalla!');
  await ctx.editMessageReplyMarkup(undefined);
  await ctx.reply('🎉 *Tabriklaymiz!* Maqsadingizga erishganingiz bilan faxrlanamiz! Yangi marra uchun yana kapsula yozing ✍️', {
    parse_mode: 'Markdown'
  });
});

bot.action(/^goal_next_(.+)$/, async (ctx) => {
  await ctx.answerCbQuery();
  await ctx.editMessageReplyMarkup(undefined);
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

  if (gc.wishes.length === 0) return ctx.reply('Hali hech kim `/tilak` yozmadi!');

  gc.active = false;
  gc.sealed = true;
  await gc.save();

  ctx.reply(`🔒 *Guruh kapsulasi muhrlandi!* (${gc.wishes.length} ta tilak)\n📬 Ochilish sanasi: *${formatUzDate(gc.deliverAt)}*`, {
    parse_mode: 'Markdown'
  });
});

// Telegram Stars (VIP)
bot.action('buy_vip', async (ctx) => {
  await ctx.answerCbQuery();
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
  await User.findOneAndUpdate({ telegramId: ctx.from.id }, { isVip: true });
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
  if (existing?.step === 'unlock_pin' && ctx.message.text) {
    const attemptKey = `${ctx.from.id}_${existing.capId}`;
    const info = pinAttemptMap.get(attemptKey) || { count: 0, lockedUntil: 0 };
    if (Date.now() < info.lockedUntil) {
      return ctx.reply('⏳ Juda ko‘p noto‘g‘ri urinish! 5 daqiqadan keyin qayta urinib ko‘ring.');
    }

    const pinInput = ctx.message.text.trim();
    const cap = await Capsule.findById(existing.capId);
    if (!cap) {
      draftStore.delete(ctx.from.id);
      return ctx.reply('❌ Kapsula topilmadi.');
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

  if (existing?.step === 'awaiting_title' && ctx.message.text) {
    existing.title = ctx.message.text.trim().slice(0, 40);
    existing.step = 'panel';
    draftStore.set(ctx.from.id, existing);
    const settings = await getSettings();
    return ctx.reply(getPanelText(existing), {
      parse_mode: 'Markdown',
      ...getCapsulePanelKeyboard(existing, settings)
    });
  }

  if (existing?.step === 'awaiting_pin' && ctx.message.text) {
    const pinText = ctx.message.text.trim();
    if (!/^\d{4}$/.test(pinText)) {
      return ctx.reply('❗️ Faqat 4 ta raqam kiriting (masalan: `2027`):', {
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

  if (existing?.awaitingCustomDate && ctx.message.text) {
    const match = ctx.message.text.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (!match) {
      return ctx.reply('❗️ Sanani to‘g‘ri formatda kiriting. Masalan: `15.08.2027`', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      });
    }
    const targetDate = new Date(`${match[3]}-${match[2]}-${match[1]}T09:00:00+05:00`);
    if (Number.isNaN(targetDate.getTime()) || targetDate <= new Date()) {
      return ctx.reply('❗️ Kelajakdagi sanani kiriting (bugundan keyingi kun).', {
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
    await ctx.answerCbQuery('✅ Rahmat! Endi xabaringizni yuboring.');
    await ctx.deleteMessage();
  } else {
    await ctx.answerCbQuery('❌ Hali obuna bo‘lmagansiz!', { show_alert: true });
  }
});

bot.action('cycle_mood', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft) return ctx.answerCbQuery('Avval xabar yuboring!', { show_alert: true });

  draft.moodIdx = ((draft.moodIdx || 0) + 1) % MOOD_LIST.length;
  draft.mood = MOOD_LIST[draft.moodIdx];
  draftStore.set(ctx.from.id, draft);

  const settings = await getSettings();
  await ctx.answerCbQuery(`Kayfiyat: ${draft.mood}`);
  await ctx.editMessageText(getPanelText(draft), {
    parse_mode: 'Markdown',
    ...getCapsulePanelKeyboard(draft, settings)
  });
});

bot.action('set_title', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft) return ctx.answerCbQuery('Avval xabar yuboring!', { show_alert: true });
  draft.step = 'awaiting_title';
  draftStore.set(ctx.from.id, draft);
  await ctx.answerCbQuery();
  await ctx.editMessageText('📝 *Kapsula uchun qisqa nom yozing* (masalan: _"2027 maqsadlarim"_):', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action('set_pin', async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft) return ctx.answerCbQuery('Avval xabar yuboring!', { show_alert: true });
  draft.step = 'awaiting_pin';
  draftStore.set(ctx.from.id, draft);
  await ctx.answerCbQuery();
  await ctx.editMessageText('🔢 *4 xonali PIN-kod yozing* (masalan: `2027`):', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
  });
});

bot.action(/^date_(.+)$/, async (ctx) => {
  const draft = draftStore.get(ctx.from.id);
  if (!draft) return ctx.answerCbQuery('Avval xabar yuboring!', { show_alert: true });

  const choice = ctx.match[1];
  if (choice === 'custom') {
    draft.awaitingCustomDate = true;
    draftStore.set(ctx.from.id, draft);
    await ctx.answerCbQuery();
    return ctx.editMessageText(
      '📅 Sanani `KK.OO.YYYY` formatida yozing (masalan: `01.09.2027`):',
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Bekor qilish', 'cancel_draft')]])
      }
    );
  }

  let targetDate;
  if (choice === 'p1') {
    targetDate = new Date();
    targetDate.setMonth(targetDate.getMonth() + Number(PRESET_1_MONTHS));
    targetDate.setHours(9, 0, 0, 0);
  } else if (choice === 'p2') {
    targetDate = new Date(PRESET_2_DATE);
  } else if (choice === 'p3') {
    targetDate = new Date(PRESET_3_DATE);
  } else if (choice === 'test1m') {
    targetDate = new Date(Date.now() + 60 * 1000);
  }

  await ctx.answerCbQuery();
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
    await ctx.editMessageText(text, { parse_mode: 'Markdown', ...shareMarkup });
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

let isCronRunning = false;

cron.schedule(
  '* * * * *',
  async () => {
    if (isCronRunning) return;
    isCronRunning = true;
    try {
      const now = new Date();
      const pendingCaps = await Capsule.find({ status: 'pending' });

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
          cap.status = 'failed';
          await cap.save();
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
          const lines = gc.wishes.map((w, i) => `${i + 1}. *${escMd(w.author)}:* ${escMd(w.text)}`).join('\n');
          await bot.telegram.sendMessage(
            gc.chatId,
            `🎉 *2026-yil Guruh Kapsulasi ochildi!*\n\n${lines}`,
            { parse_mode: 'Markdown' }
          );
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

async function startBot() {
  await connectDB();
  await bot.launch();
  console.log('Time Capsule Bot v3.1 (Tezkor UX + Xavfsizlik + JPEG Sertifikat) ishga tushdi!');
}

startBot();

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
