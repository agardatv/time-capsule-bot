const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  telegramId: { type: Number, required: true, unique: true, index: true },
  firstName: { type: String, default: 'Foydalanuvchi' },
  username: { type: String, default: '' },
  isVip: { type: Boolean, default: false },
  joinedAt: { type: Date, default: Date.now }
});

const capsuleSchema = new mongoose.Schema({
  num: { type: Number, required: true, unique: true },
  userId: { type: Number, required: true, index: true },
  targetUserId: { type: Number, required: true, index: true },
  senderName: { type: String, default: 'Dostingiz' },
  title: { type: String, default: '' },
  pin: { type: String, default: '' },
  type: { type: String, enum: ['text', 'voice', 'video_note', 'photo', 'video'], required: true },
  content: { type: String, required: true },
  caption: { type: String, default: '' },
  mood: { type: String, default: '🔥 Motivatsiya' },
  deliverAt: { type: Date, required: true, index: true },
  createdAt: { type: Date, default: Date.now },
  teaserSent: { type: Boolean, default: false },
  status: { type: String, enum: ['pending', 'locked', 'sent', 'failed'], default: 'pending', index: true }
});

const groupCapsuleSchema = new mongoose.Schema({
  chatId: { type: Number, required: true, unique: true },
  creatorId: { type: Number, required: true },
  title: { type: String, default: 'Guruh' },
  active: { type: Boolean, default: true },
  sealed: { type: Boolean, default: false },
  sent: { type: Boolean, default: false },
  wishes: [{ author: String, text: String }],
  deliverAt: { type: Date, required: true }
});

const settingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'global' },
  channelId: { type: String, default: '' },
  freeLimit: { type: Number, default: 3 },
  test1Min: { type: Boolean, default: true }
});

const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 }
});

const User = mongoose.model('User', userSchema);
const Capsule = mongoose.model('Capsule', capsuleSchema);
const GroupCapsule = mongoose.model('GroupCapsule', groupCapsuleSchema);
const Settings = mongoose.model('Settings', settingsSchema);
const Counter = mongoose.model('Counter', counterSchema);

async function connectDB() {
  const uri = process.env.MONGO_URI;
  if (!uri || uri.includes('user:password@cluster')) {
    console.error('❌ XATO: .env fayliga haqiqiy MONGO_URI ni kiriting!');
    process.exit(1);
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  console.log('✅ MongoDB ulandi');
}

async function getSettings() {
  let s = await Settings.findById('global');
  if (!s) {
    s = await Settings.create({
      _id: 'global',
      channelId: process.env.CHANNEL_ID || '',
      freeLimit: Number(process.env.FREE_LIMIT ?? 3),
      test1Min: process.env.ENABLE_TEST_1MIN === 'true'
    });
  }
  return s;
}

async function getNextCapsuleNum() {
  const c = await Counter.findByIdAndUpdate(
    'capsuleNum',
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  return c.seq;
}

async function registerUser(tgUser) {
  if (!tgUser?.id) return;
  await User.findOneAndUpdate(
    { telegramId: tgUser.id },
    {
      $set: {
        firstName: tgUser.first_name || 'Foydalanuvchi',
        username: tgUser.username || ''
      },
      $setOnInsert: {
        telegramId: tgUser.id,
        isVip: false,
        joinedAt: new Date()
      }
    },
    { upsert: true }
  );
}

async function exportBackupBuffer() {
  const [users, capsules, groupCapsules, settings] = await Promise.all([
    User.find().lean(),
    Capsule.find().lean(),
    GroupCapsule.find().lean(),
    Settings.findById('global').lean()
  ]);
  return Buffer.from(
    JSON.stringify({ exportedAt: new Date().toISOString(), users, capsules, groupCapsules, settings }, null, 2),
    'utf8'
  );
}

module.exports = {
  User,
  Capsule,
  GroupCapsule,
  Settings,
  connectDB,
  getSettings,
  getNextCapsuleNum,
  registerUser,
  exportBackupBuffer
};
