const path = require('path');
const Jimp = require('jimp');

const BG_PATH = path.join(__dirname, 'assets', 'cert-bg.png');

let fontLargePromise = null;
let fontSmallPromise = null;

function getFonts() {
  if (!fontLargePromise) fontLargePromise = Jimp.loadFont(Jimp.FONT_SANS_32_WHITE);
  if (!fontSmallPromise) fontSmallPromise = Jimp.loadFont(Jimp.FONT_SANS_16_WHITE);
  return Promise.all([fontLargePromise, fontSmallPromise]);
}

function toAscii(str) {
  return String(str || '')
    .replace(/[‘’`ʻ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

function drawGoldLine(image, x1, x2, y) {
  const gold = 0xe6c15aff;
  for (let x = x1; x <= x2; x++) {
    image.setPixelColor(gold, x, y);
    image.setPixelColor(gold, x, y + 1);
  }
}

async function generateCertificateBuffer(opts) {
  const [image, [fontLarge, fontSmall]] = await Promise.all([
    Jimp.read(BG_PATH),
    getFonts()
  ]);
  const w = image.bitmap.width; // 900

  const boxX = 165;
  const boxW = w - 330; // 570px

  image.print(
    fontLarge,
    boxX,
    370,
    { text: 'TIME CAPSULE 2027', alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER },
    boxW
  );

  image.print(
    fontLarge,
    boxX,
    415,
    {
      text: 'KAPSULA #' + toAscii(opts.capsuleNum),
      alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER
    },
    boxW
  );

  drawGoldLine(image, 270, 630, 468);

  let y = 500;
  const cleanTitle = toAscii(opts.title).slice(0, 22);
  if (cleanTitle) {
    image.print(
      fontLarge,
      boxX,
      y,
      { text: '"' + cleanTitle + '"', alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER },
      boxW
    );
    y += 54;
  }

  const cleanOwner = toAscii(opts.ownerName).slice(0, 20) || 'Foydalanuvchi';
  const cleanMood = toAscii(opts.moodLabel) || 'Motivatsiya';
  const cleanDate = toAscii(opts.deliverDate);

  const lines = [
    'Egasi: ' + cleanOwner,
    'Holat: ' + cleanMood,
    'Sana: ' + cleanDate,
    opts.isGift ? 'Turi: Dostga sovga' : 'Turi: Ozimga xat'
  ];

  for (const line of lines) {
    image.print(
      fontLarge,
      boxX,
      y,
      { text: line, alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER },
      boxW
    );
    y += 50;
  }

  drawGoldLine(image, 320, 580, 775);

  image.print(
    fontSmall,
    boxX,
    805,
    {
      text: 'Belgilangan kungacha sir saqlanadi',
      alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER
    },
    boxW
  );

  image.print(
    fontSmall,
    boxX,
    840,
    {
      text: '@' + (toAscii(opts.botUsername) || 'TimeCapsuleBot'),
      alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER
    },
    boxW
  );

  // JPEG (85% sifat) -> ~120 KB, Telegram ga bir zumda yuklanadi
  image.quality(85);
  return image.getBufferAsync(Jimp.MIME_JPEG);
}

module.exports = { generateCertificateBuffer };
