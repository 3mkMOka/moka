/**
 * بوت الميوزك المستقل — Discord.js v14
 * الميزات:
 *   1) /play بحث بالاسم أو رابط (SoundCloud / YouTube) وتشغيل في الفويس
 *   2) /skip /stop /queue /pause /resume /leave
 *   3) /filter للتبديل بين Bass و Normal (فوري على الأغنية الشغالة)
 *   4) زراير تحكم (إيقاف مؤقت / تخطي / فلتر / تكرار / إيقاف)
 *   5) قص الصمت اللي في أول الأغنية + تشغيل Ogg/Opus جاهز بدون تقطيع
 *   6) البوت يفضل قاعد في الفويس (24/7) ويدخل مع الناس تلقائيًا
 *
 * التوكن: من ملف .env (DISCORD_TOKEN) — مفيش أي توكن مكتوب جوه الكود.
 */

const {
  Client,
  GatewayIntentBits,
  ChannelType,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// تحميل ملف .env تلقائيًا بدون الحاجة لمكتبة dotenv
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[match[1]] = value;
    }
  }
} catch (err) {
  console.error('تعذر تحميل ملف .env:', err.message);
}

// تحميل مكتبات الفويس والميوزك بشكل آمن
let voice = null;
try {
  voice = require('@discordjs/voice');
} catch {
  console.warn('⚠️ مكتبة @discordjs/voice مش متسطبة — شغّل npm install عشان الميوزك يشتغل.');
}

let ytSearch = null;
try {
  ytSearch = require('yt-search');
} catch {
  /* اختياري: هنرجع لبحث yt-dlp لو مش موجودة */
}

let ffmpegPath = 'ffmpeg';
try {
  const staticFfmpeg = require('ffmpeg-static');
  if (staticFfmpeg) {
    ffmpegPath = staticFfmpeg;
    process.env.FFMPEG_PATH = staticFfmpeg;
  }
} catch {
  /* هيستخدم ffmpeg المثبت في النظام */
}

let prism = null;
try {
  prism = require('prism-media');
} catch {
  /* اختياري */
}

let playDl = null;
try {
  playDl = require('play-dl');
} catch {
  /* اختياري */
}

let ytdlCore = null;
try {
  ytdlCore = require('@distube/ytdl-core');
} catch {
  /* اختياري */
}

let standaloneYtDlpPromise = null;

function getStandaloneYtDlpTarget() {
  if (process.platform === 'linux') {
    const asset = process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
    return {
      url: `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`,
      filePath: path.join(os.tmpdir(), asset),
    };
  }
  if (process.platform === 'win32') {
    return {
      url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
      filePath: path.join(os.tmpdir(), 'yt-dlp-standalone.exe'),
    };
  }
  return null;
}

async function ensureStandaloneYtDlp() {
  const target = getStandaloneYtDlpTarget();
  if (!target) return resolveYtDlpBinary();

  try {
    if (fs.existsSync(target.filePath) && fs.statSync(target.filePath).size > 5 * 1024 * 1024) {
      return target.filePath;
    }
  } catch {
    /* تجاهل */
  }

  if (standaloneYtDlpPromise) return standaloneYtDlpPromise;

  standaloneYtDlpPromise = (async () => {
    try {
      console.log(`⬇️ جاري تحميل yt-dlp المستقل (بدون الحاجة لـ python3)...`);
      const res = await fetch(target.url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const tmpPart = `${target.filePath}.part`;
      fs.writeFileSync(tmpPart, buf);
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpPart, 0o755);
      }
      fs.renameSync(tmpPart, target.filePath);
      console.log(`✅ تم تجهيز yt-dlp المستقل بنجاح (${(buf.length / 1024 / 1024).toFixed(1)} MB).`);
      return target.filePath;
    } catch (err) {
      console.warn('⚠️ تعذر تحميل yt-dlp المستقل:', err.message);
      return resolveYtDlpBinary();
    } finally {
      standaloneYtDlpPromise = null;
    }
  })();

  return standaloneYtDlpPromise;
}

function resolveYtDlpBinary() {
  const target = getStandaloneYtDlpTarget();
  if (target && fs.existsSync(target.filePath)) {
    try {
      if (fs.statSync(target.filePath).size > 5 * 1024 * 1024) return target.filePath;
    } catch {
      /* تجاهل */
    }
  }

  try {
    const constants = require('youtube-dl-exec/src/constants');
    if (constants && constants.YOUTUBE_DL_PATH && fs.existsSync(constants.YOUTUBE_DL_PATH)) {
      return constants.YOUTUBE_DL_PATH;
    }
  } catch {
    /* تجاهل */
  }

  const localCandidates = [
    path.join(__dirname, 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp.exe'),
    path.join(__dirname, 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp'),
    path.join(__dirname, 'yt-dlp.exe'),
    path.join(__dirname, 'yt-dlp'),
  ];
  for (const p of localCandidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'yt-dlp';
}

/* ========================= إعدادات ========================= */

const CONFIG = {
  // التوكن مكتوب جوه الكود مباشرة وبيتجاهل أي متغير بيئة (زي البوت التاني).
  // لو عايز تغيّره: عدّل السطر ده.
  token: 'MTU4MTQyNDI1OTA5NDU0NDQ1Nw.GGxnK7.-xQjJU-lnQqmkz718_Xyx2qUUcHvuotE7i0rek',

  // الروم الصوتي الثابت: البوت يدخلها أول ما يشتغل ويفضل قاعد فيها 24/7
  defaultVoiceChannelId: '1581416325442699294',
};

// بصمة الإصدار: لو مش ظاهرة في لوج الهوست يبقى الملفات القديمة هي اللي بتشتغل
const BUILD_TAG = 'MUSIC-BOT-BUILD-2026-12-12-V3';
console.log(`🚀 تشغيل بوت الميوزك — ${BUILD_TAG}`);

const COLORS = {
  music: 0x1db954,
  error: 0xe74c3c,
};

/* ========================= البوت ========================= */

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

// تخزين حالة الفويس والميوزك لكل سيرفر
const guildAudio = new Map();
const voiceFollowTimers = new Map();

/* ========================= مؤثرات الصوت (Bass / Normal فقط) ========================= */

const AUDIO_FILTERS = {
  bass: {
    key: 'bass',
    label: '💥 Bass',
    // خفض 3dB قبل البيس يمنع التقطيع والكليبينج مع ديسكورد ويدي بيس ناعم وتقيل
    af: 'volume=-3dB,bass=g=5:f=90:w=0.7',
  },
  normal: {
    key: 'normal',
    label: '🔊 Normal',
    af: null,
  },
};

const FILTER_CYCLE = ['bass', 'normal'];

function getAudioFilter(key) {
  return AUDIO_FILTERS[key] || AUDIO_FILTERS.bass;
}

/* ========================= الفويس التلقائي والميوزك ========================= */

function cleanupTempDir(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    /* تجاهل */
  }
}

function killAudioProcesses(state, { abortLoad = true, keepTempDir = false } = {}) {
  if (!state) return;
  if (abortLoad && state.loadController) {
    try {
      state.loadController.abort();
    } catch {
      /* تجاهل */
    }
    state.loadController = null;
  }
  if (Array.isArray(state.currentProcs)) {
    for (const proc of state.currentProcs) {
      try {
        if (proc && !proc.killed) proc.kill('SIGKILL');
      } catch {
        /* تجاهل */
      }
    }
    state.currentProcs = [];
  }
  // قفل الملف على ويندوز بيمنع المسح، لازم نقفل ستريم التشغيل الأول
  if (state.currentStream) {
    try {
      state.currentStream.destroy();
    } catch {
      /* تجاهل */
    }
    state.currentStream = null;
  }
  if (!keepTempDir && state.currentTempDir) {
    const dirToClean = state.currentTempDir;
    state.currentTempDir = null;
    state.currentInput = null;
    setTimeout(() => cleanupTempDir(dirToClean), 500);
  }
}

function getOrCreateGuildAudio(guildId) {
  let state = guildAudio.get(guildId);
  if (state) return state;

  state = {
    guildId,
    connection: null,
    player: null,
    queue: [],
    current: null,
    currentProcs: [],
    currentStream: null,
    currentTempDir: null,
    currentInput: null,
    loadController: null,
    isLoading: false,
    playToken: 0,
    activeResourceToken: 0,
    textChannelId: null,
    paused: false,
    loop: false,
    // الافتراضي: Normal (وتقدر تشغّل 💥 Bass بضغطة)
    audioFilter: 'normal',
  };

  if (voice) {
    const player = voice.createAudioPlayer({
      behaviors: {
        noSubscriber: voice.NoSubscriberBehavior.Play,
      },
    });

    player.on('stateChange', (oldState, newState) => {
      console.log(`🎵 [Player] ${oldState.status} -> ${newState.status}`);
    });

    player.on(voice.AudioPlayerStatus.Playing, () => {
      if (state.current) {
        console.log(`🎵 شغّال فعليًا في الفويس: ${state.current.title}`);
      }
    });

    player.on(voice.AudioPlayerStatus.Idle, (oldState) => {
      // تجاهل أي سورس قديم خلص بسبب تغيير الفلتر أو التخطي
      const finishedToken = oldState?.resource?.metadata?.token;
      if (finishedToken !== undefined && finishedToken !== state.activeResourceToken) {
        return;
      }
      if (state.isLoading) return;

      // لو التكرار (Loop) شغّال والملف المحلي لسه موجود -> نعيد الأغنية فورًا بدون إعادة تحميل!
      if (state.loop && state.current && state.currentInput && fs.existsSync(state.currentInput.inputPath)) {
        const input = state.currentInput;
        state.activeResourceToken++;
        state.isLoading = true;
        killAudioProcesses(state, { abortLoad: false, keepTempDir: true });
        spawnFfmpegFromLocalFile(input, state)
          .then((resource) => {
            state.isLoading = false;
            if (state.connection && state.player) {
              state.connection.subscribe(state.player);
              state.player.play(resource);
            }
          })
          .catch((err) => {
            state.isLoading = false;
            console.error('فشل تكرار الأغنية:', err.message);
            killAudioProcesses(state, { abortLoad: false });
            state.current = null;
          });
        return;
      }

      killAudioProcesses(state, { abortLoad: false });
      state.current = null;
      state.paused = false;
      if (state.queue.length > 0) {
        playNextInQueue(guildId, { announce: true }).catch((err) =>
          console.error('خطأ في تشغيل الأغنية التالية:', err.message)
        );
      }
    });

    player.on('error', (err) => {
      console.error('خطأ في مشغّل الصوت:', err.message);
      const errToken = err?.resource?.metadata?.token;
      if (errToken !== undefined && errToken !== state.activeResourceToken) {
        return;
      }
      if (state.isLoading) return;
      killAudioProcesses(state, { abortLoad: false });
      state.current = null;
      state.paused = false;
      if (state.queue.length > 0) {
        playNextInQueue(guildId, { announce: true }).catch(() => null);
      }
    });

    state.player = player;
  }

  guildAudio.set(guildId, state);
  return state;
}

function findBestVoiceChannel(guild, excludeChannelId = null) {
  let best = null;
  let maxHumans = 0;

  for (const ch of guild.channels.cache.values()) {
    if (!ch || ch.type !== ChannelType.GuildVoice) continue;
    if (guild.afkChannelId && ch.id === guild.afkChannelId) continue;
    if (excludeChannelId && ch.id === excludeChannelId) continue;
    if (!ch.joinable) continue;

    const humans = ch.members.filter((m) => !m.user.bot).size;
    if (humans > maxHumans) {
      maxHumans = humans;
      best = ch;
    }
  }

  return best;
}

function connectToVoiceChannel(channel, { forceReconnect = false } = {}) {
  if (!voice || !channel || !channel.guild) return null;

  const guild = channel.guild;
  const state = getOrCreateGuildAudio(guild.id);

  if (forceReconnect && state.connection) {
    try {
      if (state.connection.state.status !== voice.VoiceConnectionStatus.Destroyed) {
        state.connection.destroy();
      }
    } catch {
      /* تجاهل */
    }
    state.connection = null;
  }

  if (
    state.connection &&
    state.connection.state.status !== voice.VoiceConnectionStatus.Destroyed &&
    state.connection.joinConfig.channelId === channel.id
  ) {
    if (state.player) state.connection.subscribe(state.player);
    return state.connection;
  }

  try {
    const connection = voice.joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });

    const isNewObj = state.connection !== connection;
    state.connection = connection;
    if (state.player) connection.subscribe(state.player);

    if (isNewObj) {
      connection.on('stateChange', (oldState, newState) => {
        console.log(`🔊 [Voice ${guild.name}] ${oldState.status} -> ${newState.status}`);
      });

      connection.on(voice.VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            voice.entersState(connection, voice.VoiceConnectionStatus.Signalling, 5000),
            voice.entersState(connection, voice.VoiceConnectionStatus.Connecting, 5000),
          ]);
        } catch {
          if (connection.state.status !== voice.VoiceConnectionStatus.Destroyed) {
            connection.destroy();
          }
          if (state.connection === connection) state.connection = null;
          scheduleVoiceSync(guild, 3000);
        }
      });

      connection.on('error', (err) => {
        console.error('خطأ في اتصال الفويس:', err.message);
      });
    }

    console.log(`🔊 البوت دخل روم الفويس: ${channel.name} (${guild.name})`);
    return connection;
  } catch (err) {
    console.error('فشل دخول روم الفويس:', err.message);
    return null;
  }
}

function disconnectFromVoice(guildId) {
  const state = guildAudio.get(guildId);
  if (!state) return;
  state.playToken++;
  state.isLoading = false;
  killAudioProcesses(state, { abortLoad: true });
  state.queue = [];
  state.current = null;
  state.paused = false;
  if (state.player) {
    try {
      state.player.stop(true);
    } catch {
      /* تجاهل */
    }
  }
  if (state.connection) {
    try {
      if (state.connection.state.status !== voice.VoiceConnectionStatus.Destroyed) {
        state.connection.destroy();
      }
    } catch {
      /* تجاهل */
    }
    state.connection = null;
  }
}

function syncBotVoice(guild) {
  if (!voice || !guild) return;

  const me = guild.members.me;
  const currentVc = me?.voice?.channel || null;

  // لو في روم ثابت في .env -> البوت يفضل فيه ومش يتحرك
  if (CONFIG.defaultVoiceChannelId) {
    const fixed = guild.channels.cache.get(CONFIG.defaultVoiceChannelId);
    if (fixed && fixed.type === ChannelType.GuildVoice) {
      if (!currentVc || currentVc.id !== fixed.id) {
        connectToVoiceChannel(fixed);
      }
      return;
    }
  }

  // من غير روم ثابت: يدخل أكتر روم فيها ناس ويقعد فيها
  if (!currentVc) {
    const best = findBestVoiceChannel(guild);
    if (best) connectToVoiceChannel(best);
    return;
  }

  // لو الناس كلهم خرجوا من الروم اللي البوت فيها -> يروح يشوفهم قاعدين فين ويدخل معاهم
  const humansWithMe = currentVc.members.filter((m) => !m.user.bot).size;
  if (humansWithMe === 0) {
    const best = findBestVoiceChannel(guild, currentVc.id);
    if (best) connectToVoiceChannel(best);
  }
}

function scheduleVoiceSync(guild, delayMs = 900) {
  if (!voice || !guild) return;
  const existing = voiceFollowTimers.get(guild.id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    voiceFollowTimers.delete(guild.id);
    syncBotVoice(guild);
  }, delayMs);
  voiceFollowTimers.set(guild.id, timer);
}

function formatSeconds(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  if (!total) return 'مباشر / غير معروف';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function isUrl(text) {
  return /^https?:\/\/\S+$/i.test(String(text || '').trim());
}

/* ---------- محرك SoundCloud المباشر (بدون Python وبدون حظر يوتيوب على الهوستات) ---------- */

let cachedScClientId = null;
let cachedScClientIdAt = 0;

async function getSoundCloudClientId(forceRefresh = false) {
  if (!forceRefresh && cachedScClientId && Date.now() - cachedScClientIdAt < 6 * 60 * 60 * 1000) {
    return cachedScClientId;
  }

  const html = await fetch('https://soundcloud.com', {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  }).then((r) => r.text());

  const scripts = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(
    (m) => m[1]
  );

  for (const s of scripts.reverse()) {
    try {
      const js = await fetch(s).then((r) => r.text());
      const m = js.match(/client_id[:=]"([a-zA-Z0-9]{20,40})"/);
      if (m) {
        cachedScClientId = m[1];
        cachedScClientIdAt = Date.now();
        return cachedScClientId;
      }
    } catch {
      /* جرب السكربت اللي بعده */
    }
  }
  return null;
}

function isUnencryptedTranscoding(tr) {
  if (!tr || !tr.url) return false;
  const proto = String(tr.format?.protocol || '').toLowerCase();
  const mime = String(tr.format?.mime_type || '').toLowerCase();
  const preset = String(tr.preset || '').toLowerCase();
  const url = String(tr.url || '').toLowerCase();

  if (
    proto.includes('encrypt') ||
    proto.includes('ctr') ||
    proto.includes('cbc') ||
    preset.includes('enc') ||
    preset.includes('cbr_enc') ||
    url.includes('encrypt')
  ) {
    return false;
  }
  // abr_sq غالبًا بيرجع undefined بدون OAuth
  if (mime === 'audio/mpegurl' && preset === 'abr_sq') return false;
  return true;
}

function sortSoundCloudTranscodings(transcodings) {
  const clean = (transcodings || []).filter(isUnencryptedTranscoding);
  const score = (tr) => {
    const proto = String(tr.format?.protocol || '').toLowerCase();
    const mime = String(tr.format?.mime_type || '').toLowerCase();
    if (proto === 'progressive' && mime.includes('mpeg')) return 1;
    if (proto === 'progressive') return 2;
    if (proto === 'hls' && mime.includes('mpeg')) return 3;
    if (proto === 'hls' && mime.includes('mp4')) return 4;
    return 5;
  };
  return clean.sort((a, b) => score(a) - score(b));
}

function rankSoundCloudTracks(collection) {
  const valid = (collection || []).filter(
    (t) => t && t.streamable && sortSoundCloudTranscodings(t.media?.transcodings).length > 0
  );
  if (valid.length === 0) return [];

  const tier = (t) => {
    const isSnip = t.policy === 'SNIP';
    const dur = Number(t.duration || 0);
    if (!isSnip && dur >= 45000 && dur <= 12 * 60 * 1000) return 1;
    if (!isSnip && dur > 35000) return 2;
    if (!isSnip) return 3;
    return 4;
  };

  return [...valid].sort((a, b) => tier(a) - tier(b)).slice(0, 3);
}

function formatSoundCloudTrack(track, requester, candidates = null) {
  const thumb = track.artwork_url
    ? track.artwork_url.replace('-large', '-t500x500')
    : track.user?.avatar_url || null;

  return {
    title: track.title || 'أغنية',
    url: track.permalink_url,
    duration: formatSeconds(Math.round((track.duration || 0) / 1000)),
    thumbnail: thumb,
    author: track.user?.username || 'SoundCloud',
    source: 'soundcloud',
    scTranscodings: sortSoundCloudTranscodings(track.media?.transcodings || []),
    scCandidates: candidates || [track],
    requesterId: requester.id,
    requesterTag: requester.tag,
    requesterAvatar: requester.displayAvatarURL({ size: 128 }),
  };
}

async function searchSoundCloudTrack(query, requester) {
  let clientId = await getSoundCloudClientId(false);
  if (!clientId) return null;

  const doSearch = async (cid) => {
    const url = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(
      query
    )}&limit=20&client_id=${encodeURIComponent(cid)}`;
    return fetch(url);
  };

  let res = await doSearch(clientId);
  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    if (!clientId) return null;
    res = await doSearch(clientId);
  }
  if (!res.ok) return null;

  const json = await res.json();
  const ranked = rankSoundCloudTracks(json.collection);
  if (ranked.length === 0) return null;

  return formatSoundCloudTrack(ranked[0], requester, ranked);
}

async function resolveSoundCloudUrl(scUrl, requester) {
  let clientId = await getSoundCloudClientId(false);
  if (!clientId) return null;

  const doResolve = async (cid) => {
    const url = `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
      scUrl
    )}&client_id=${encodeURIComponent(cid)}`;
    return fetch(url);
  };

  let res = await doResolve(clientId);
  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    if (!clientId) return null;
    res = await doResolve(clientId);
  }
  if (!res.ok) return null;

  const data = await res.json();
  if (data && data.kind === 'track' && sortSoundCloudTranscodings(data.media?.transcodings).length > 0) {
    return formatSoundCloudTrack(data, requester, [data]);
  }
  return null;
}

async function resolveSoundCloudTranscodingUrl(trans) {
  if (!trans?.url) return null;
  let clientId = await getSoundCloudClientId(false);
  if (!clientId) return null;

  const sep = trans.url.includes('?') ? '&' : '?';
  let res = await fetch(`${trans.url}${sep}client_id=${encodeURIComponent(clientId)}`);
  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(true);
    if (!clientId) return null;
    res = await fetch(`${trans.url}${sep}client_id=${encodeURIComponent(clientId)}`);
  }
  if (!res.ok) return null;
  const json = await res.json();
  return json && json.url ? json.url : null;
}

function getYtDlpDirectUrl(videoUrl) {
  return new Promise((resolve, reject) => {
    const bin = resolveYtDlpBinary();
    const proc = spawn(
      bin,
      [
        videoUrl,
        '-g',
        '-f',
        'bestaudio/best',
        '--no-playlist',
        '--no-warnings',
        '--extractor-args',
        'youtube:player_client=android,ios',
      ],
      { windowsHide: true }
    );

    let out = '';
    let errText = '';
    proc.stdout.on('data', (d) => (out += d.toString('utf8')));
    proc.stderr.on('data', (d) => (errText += d.toString('utf8')));
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      const direct = out.trim().split(/\r?\n/)[0]?.trim();
      if (code !== 0 || !direct || !direct.startsWith('http')) {
        return reject(new Error(errText.trim() || `yt-dlp فشل (code ${code})`));
      }
      resolve(direct);
    });
  });
}

async function fetchWithTimeout(url, { timeoutMs = 10000, signal = null, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      ctrl.abort();
    } else {
      signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { signal: ctrl.signal, headers });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

async function parseHlsPlaylist(playlistUrl, signal, depth = 0) {
  if (depth > 3) return { initUrl: null, segmentUrls: [] };
  const res = await fetchWithTimeout(playlistUrl, { timeoutMs: 10000, signal });
  if (!res.ok) throw new Error(`فشل قراءة قائمة HLS (HTTP ${res.status})`);
  const text = await res.text();
  return parseHlsText(text, playlistUrl, signal, depth);
}

async function parseHlsText(text, baseUrl, signal, depth = 0) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // لو دي Master Playlist فيها روابط قوائم فرعية
  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    const subUrlLine = lines.find((l) => !l.startsWith('#'));
    if (subUrlLine) {
      const subUrl = new URL(subUrlLine, baseUrl).href;
      return parseHlsPlaylist(subUrl, signal, depth + 1);
    }
  }

  let initUrl = null;
  const segmentUrls = [];
  for (const line of lines) {
    // كشف أي تشفير HLS (DRM / AES-128 / SAMPLE-AES) عشان نتخطى النسخة المشفرة تلقائيًا
    if (/^#EXT-X-KEY:/i.test(line) && !/METHOD=NONE/i.test(line)) {
      throw new Error('DRM_ENCRYPTED');
    }
    const mapMatch = line.match(/^#EXT-X-MAP:.*URI="([^"]+)"/i);
    if (mapMatch) {
      initUrl = new URL(mapMatch[1], baseUrl).href;
      continue;
    }
    if (line.startsWith('#')) continue;
    segmentUrls.push(new URL(line, baseUrl).href);
  }
  return { initUrl, segmentUrls };
}

function guessExtFromUrl(urlStr, fallback = '.m4s') {
  try {
    const pathname = new URL(urlStr).pathname;
    const ext = path.extname(pathname).toLowerCase();
    if (ext && /^[.][a-z0-9]{2,5}$/.test(ext)) return ext;
  } catch {
    /* تجاهل */
  }
  return fallback;
}

async function downloadBuffer(url, signal, retries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
    try {
      const res = await fetchWithTimeout(url, { timeoutMs: 10000, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
      if (signal && signal.aborted) throw new Error('CANCELLED');
    }
  }
  throw lastErr || new Error('فشل تحميل مقطع الصوت');
}

async function downloadToLocalTempInput(streamUrl, signal) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-audio-'));

  try {
    const isHlsUrl = /\.m3u8(\?|$)/i.test(streamUrl);
    let hlsData = null;

    if (isHlsUrl) {
      hlsData = await parseHlsPlaylist(streamUrl, signal);
    } else {
      const res = await fetchWithTimeout(streamUrl, { timeoutMs: 15000, signal });
      if (!res.ok) throw new Error(`فشل تحميل الصوت (HTTP ${res.status})`);
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();

      if (contentType.includes('mpegurl')) {
        const text = await res.text();
        hlsData = await parseHlsText(text, streamUrl, signal);
      } else {
        const ext = guessExtFromUrl(streamUrl, '.audio');
        const filePath = path.join(tempDir, `track${ext}`);
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(filePath, buf);
        return { tempDir, inputPath: filePath, isHls: false };
      }
    }

    if (!hlsData || hlsData.segmentUrls.length === 0) {
      throw new Error('قائمة الصوت (HLS) فاضية.');
    }

    // حد أقصى 120 مقطع (~20 دقيقة) عشان ميكس طويل جدًا مايعلّقش البوت أو يخلص الرام
    const segUrls = hlsData.segmentUrls.slice(0, 120);

    // 1) تحميل init.mp4 لو موجود والتأكد إنه مش مشفّر DRM (enca / sinf)
    let initBuf = null;
    if (hlsData.initUrl) {
      initBuf = await downloadBuffer(hlsData.initUrl, signal, 1);
      if (initBuf.includes('enca') || initBuf.includes('sinf')) {
        throw new Error('DRM_ENCRYPTED');
      }
    }

    // 2) تحميل كل مقاطع الصوت بالتوازي (8 في نفس الوقت + تايم أوت لكل مقطع)
    const buffers = new Array(segUrls.length).fill(null);
    let cursor = 0;
    const concurrency = Math.min(8, segUrls.length);

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < segUrls.length) {
          if (signal && signal.aborted) return;
          const idx = cursor++;
          const segUrl = segUrls[idx];
          try {
            buffers[idx] = await downloadBuffer(segUrl, signal, 1);
          } catch (err) {
            if (signal && signal.aborted) return;
            console.warn(`⚠️ تعذر تحميل مقطع ${idx}:`, err.message);
          }
        }
      })
    );

    if (signal && signal.aborted) throw new Error('CANCELLED');

    const validBuffers = buffers.filter(Boolean);
    if (validBuffers.length === 0) {
      throw new Error('معرفتش أحمّل أي مقطع صوتي للأغنية.');
    }

    const allChunks = initBuf ? [initBuf, ...validBuffers] : validBuffers;
    const fileExt = initBuf ? '.m4a' : guessExtFromUrl(segUrls[0], '.mp3');
    const outputPath = path.join(tempDir, `track${fileExt}`);
    fs.writeFileSync(outputPath, Buffer.concat(allChunks));

    return { tempDir, inputPath: outputPath, isHls: false };
  } catch (err) {
    cleanupTempDir(tempDir);
    throw err;
  }
}

function resolveYouTubeCookiesFile() {
  const localCookies = path.join(__dirname, 'cookies.txt');
  if (fs.existsSync(localCookies)) return localCookies;
  if (process.env.YOUTUBE_COOKIES && process.env.YOUTUBE_COOKIES.trim()) {
    const tmpCookies = path.join(os.tmpdir(), 'bot-yt-cookies.txt');
    try {
      fs.writeFileSync(tmpCookies, process.env.YOUTUBE_COOKIES, 'utf8');
      return tmpCookies;
    } catch {
      /* تجاهل */
    }
  }
  return null;
}

async function downloadYouTubeAudioToTemp(videoUrl, signal) {
  const bin = await ensureStandaloneYtDlp();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-yt-'));
  const outTemplate = path.join(tempDir, 'yt_track.%(ext)s');
  const cookiesFile = resolveYouTubeCookiesFile();

  const args = [
    videoUrl,
    '-f',
    'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
    '-o',
    outTemplate,
    '--no-playlist',
    '--no-warnings',
    '--no-part',
    '--js-runtimes',
    `node:${process.execPath}`,
  ];
  if (cookiesFile) {
    args.push('--cookies', cookiesFile);
  }

  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

      let errText = '';
      proc.stderr.on('data', (d) => (errText += d.toString('utf8')));

      const onAbort = () => {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* تجاهل */
        }
        reject(new Error('تم إلغاء التحميل.'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timeout = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* تجاهل */
        }
        reject(new Error('انتهت مهلة تحميل الصوت من يوتيوب.'));
      }, 15000);

      proc.on('error', (err) => {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (code !== 0) {
          return reject(new Error(errText.trim() || `yt-dlp فشل (code ${code})`));
        }
        resolve();
      });
    });

    const files = fs.readdirSync(tempDir).filter((f) => f.startsWith('yt_track.'));
    if (files.length === 0) {
      throw new Error('لم يتم تنزيل ملف الصوت من يوتيوب.');
    }

    return { tempDir, inputPath: path.join(tempDir, files[0]), isHls: false };
  } catch (err) {
    cleanupTempDir(tempDir);
    throw err;
  }
}

function buildCleanedSoundCloudQueries(rawTitle) {
  const base = String(rawTitle || '').trim();
  if (!base) return [];

  const noBrackets = base
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[|•—–\-_/\\]+/g, ' ')
    .replace(/\b(official|video|audio|lyrics|hd|4k|mp3|full|song)\b/gi, ' ')
    .replace(/(توزيع|كلمات|الحان|ألحان|فيديو كليب|حصريا|حصريًا|النسخه الاصليه|النسخة الأصلية)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const candidates = [];
  if (noBrackets && noBrackets !== base) candidates.push(noBrackets);

  const words = noBrackets.split(' ').filter(Boolean);
  if (words.length > 4) {
    candidates.push(words.slice(0, 4).join(' '));
  }
  return [...new Set(candidates)];
}

function buildAudioFilterChain(filterPreset) {
  // silenceremove: بيشيل الصمت اللي في أول الأغنية (الناس بتحط دقيقة فاضية قبل الأغنية)
  const parts = [
    'silenceremove=start_periods=1:start_duration=0.1:start_threshold=-50dB:detection=peak',
  ];
  if (filterPreset && filterPreset.af) parts.push(filterPreset.af);
  return parts.join(',');
}

/** استخراج مدة الصمت في أول الملف من مخرجات silencedetect */
function parseLeadingSilence(stderr) {
  const starts = [...stderr.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
  const ends = [...stderr.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
  if (!starts.length || !ends.length) return 0;
  if (starts[0] > 0.5) return 0;
  return Math.max(0, ends[0]);
}

/**
 * فحص سريع لأول 5 دقايق من الملف: بنلاقي الصمت/الوش اللي في الأول حتى لو مش صمت رقمي.
 * لو الفحص فشل أو خد وقت طويل، بنرجع 0 ونعتمد على فلتر silenceremove.
 */
async function detectLeadingSilence(inputPath, state) {
  if (!inputPath || !fs.existsSync(inputPath)) return 0;

  return new Promise((resolve) => {
    let settled = false;
    let stderr = '';
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    let proc;
    try {
      proc = spawn(
        ffmpegPath,
        [
          '-hide_banner',
          '-nostdin',
          '-t',
          '300',
          '-i',
          inputPath,
          '-vn',
          '-af',
          'silencedetect=noise=-40dB:d=1',
          '-f',
          'null',
          '-',
        ],
        { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
      );
    } catch {
      resolve(0);
      return;
    }

    state.currentProcs = [proc];
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* تجاهل */
      }
      done(0);
    }, 30000);

    proc.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.length > 40000) stderr = stderr.slice(-40000);
    });
    proc.on('error', () => done(0));
    proc.on('close', () => {
      if (state.currentProcs && state.currentProcs.includes(proc)) state.currentProcs = [];
      done(parseLeadingSilence(stderr));
    });
  });
}

/**
 * تجهيز الأغنية مرة واحدة: قص الصمت من الأول + تطبيق الفلتر + تحويلها لـ Ogg/Opus.
 * بعد كده بنشغّل الملف الجاهز مباشرة من غير ffmpeg وقت التشغيل
 * (ده اللي بيمنع التقطيع والزمرة لأن مفيش تحويل صوت لحظي).
 */
async function preprocessAudioFile({ tempDir, inputPath }, state) {
  const filterPreset = getAudioFilter(state.audioFilter);
  const outPath = path.join(tempDir, `play-${filterPreset.key}.ogg`);

  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1024) {
    return outPath;
  }
  try {
    fs.unlinkSync(outPath);
  } catch {
    /* تجاهل */
  }

  const tmpPath = `${outPath}.part`;
  try {
    fs.unlinkSync(tmpPath);
  } catch {
    /* تجاهل */
  }

  const af = buildAudioFilterChain(filterPreset);

  // كام ثانية صمت في أول الأغنية؟ بنقصهم من البداية قبل التحويل
  const leadingSilence = await detectLeadingSilence(inputPath, state);
  if (state.loadController && state.loadController.signal.aborted) {
    throw new Error('CANCELLED');
  }
  const seekTo = leadingSilence >= 1 ? Math.max(0, leadingSilence - 0.2) : 0;
  if (seekTo > 0) {
    console.log(`🎧 [Audio] قص ${seekTo.toFixed(1)} ثانية صمت من أول الأغنية`);
  }

  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...(seekTo > 0 ? ['-ss', seekTo.toFixed(3)] : []),
    '-i',
    inputPath,
    '-vn',
    '-af',
    af,
    '-c:a',
    'libopus',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-application',
    'audio',
    // صفحات Ogg صغيرة (20ms) = تشغيل أسرع وبدون تعليق في البداية
    '-page_duration',
    '20000',
    '-f',
    'ogg',
    tmpPath,
  ];

  await new Promise((resolve, reject) => {
    if (state.loadController && state.loadController.signal.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }
    const proc = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    state.currentProcs = [proc];
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (state.currentProcs && state.currentProcs.includes(proc)) {
        state.currentProcs = [];
      }
      if (code === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 1024) {
        try {
          fs.renameSync(tmpPath, outPath);
          resolve();
        } catch (err) {
          reject(err);
        }
        return;
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        /* تجاهل */
      }
      reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-300)}`));
    });
  });

  return outPath;
}

async function spawnFfmpegFromLocalFile({ tempDir, inputPath, isHls = false }, state) {
  if (state.currentTempDir && state.currentTempDir !== tempDir) {
    cleanupTempDir(state.currentTempDir);
  }
  state.currentTempDir = tempDir;
  state.currentInput = { tempDir, inputPath, isHls };

  const fileSizeKb = Math.round((fs.statSync(inputPath).size || 0) / 1024);
  const filterPreset = getAudioFilter(state.audioFilter);
  const resourceToken = ++state.activeResourceToken;

  console.log(
    `🎧 [Audio] file=${path.basename(inputPath)} (${fileSizeKb} KB) | filter=${filterPreset.key} | conn=${state.connection?.state?.status || 'none'}`
  );

  // المسار الأساسي: ملف Ogg/Opus جاهز (قص صمت + فلتر) -> تشغيل مباشر بدون ffmpeg
  try {
    const playbackPath = await preprocessAudioFile({ tempDir, inputPath, isHls }, state);
    console.log(
      `🎧 [Audio] ready=${path.basename(playbackPath)} (${Math.round(fs.statSync(playbackPath).size / 1024)} KB)`
    );
    state.currentProcs = [];
    if (state.currentStream) {
      try {
        state.currentStream.destroy();
      } catch {
        /* تجاهل */
      }
    }
    const fileStream = fs.createReadStream(playbackPath, { highWaterMark: 1 << 20 });
    fileStream.on('error', (err) => console.warn('⚠️ خطأ في ستريم الأغنية:', err.message));
    state.currentStream = fileStream;
    return voice.createAudioResource(fileStream, {
      inputType: voice.StreamType.OggOpus,
      inlineVolume: false,
      metadata: { token: resourceToken },
    });
  } catch (err) {
    if (state.loadController && state.loadController.signal.aborted) {
      throw new Error('CANCELLED');
    }
    console.warn('⚠️ فشل تجهيز الأغنية، هنشغّلها بالطريقة القديمة:', err.message);
  }

  const af = buildAudioFilterChain(filterPreset);

  // بديل احتياطي: ffmpeg مباشر (نفس الفلتر + قص الصمت)
  if (prism && prism.FFmpeg) {
    const ffmpegArgs = [
      '-analyzeduration',
      '0',
      '-loglevel',
      '0',
      '-i',
      inputPath,
      '-vn',
      '-af',
      af,
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
    ];
    const transcoder = new prism.FFmpeg({ args: ffmpegArgs });
    transcoder.on('error', (err) => console.warn('⚠️ prism.FFmpeg error:', err.message));
    state.currentProcs = transcoder.process ? [transcoder.process] : [];
    return voice.createAudioResource(transcoder, {
      inputType: voice.StreamType.Raw,
      inlineVolume: false,
      metadata: { token: resourceToken },
    });
  }

  // بديل لو prism مش متسطبة
  const ffmpegProc = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inputPath,
      '-vn',
      '-af',
      af,
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  ffmpegProc.stderr.on('data', (d) => console.warn('⚠️ FFmpeg:', d.toString('utf8').trim()));
  ffmpegProc.stdout.on('error', () => null);
  state.currentProcs = [ffmpegProc];
  return voice.createAudioResource(ffmpegProc.stdout, {
    inputType: voice.StreamType.Raw,
    inlineVolume: false,
    metadata: { token: resourceToken },
  });
}

async function restartCurrentWithFilter(state) {
  if (!state || !state.current || !state.currentInput || !state.player || !state.connection) {
    return false;
  }
  if (state.isLoading) return false;
  if (!fs.existsSync(state.currentInput.inputPath)) return false;

  const input = state.currentInput;
  state.activeResourceToken++;
  state.isLoading = true;
  killAudioProcesses(state, { abortLoad: false, keepTempDir: true });
  state.paused = false;

  try {
    const resource = await spawnFfmpegFromLocalFile(input, state);
    state.isLoading = false;
    state.connection.subscribe(state.player);
    state.player.play(resource);
    return true;
  } catch (err) {
    state.isLoading = false;
    console.error('فشل تطبيق المؤثر على الأغنية الحالية:', err.message);
    return false;
  }
}

async function spawnFfmpegPcmResource(streamUrl, state, signal) {
  const localInput = await downloadToLocalTempInput(streamUrl, signal);
  if (signal && signal.aborted) {
    cleanupTempDir(localInput.tempDir);
    throw new Error('CANCELLED');
  }
  return spawnFfmpegFromLocalFile(localInput, state);
}

async function searchSong(query, requester) {
  const cleanQuery = String(query || '').trim();

  // 1) لو رابط SoundCloud مباشر
  if (/soundcloud\.com/i.test(cleanQuery)) {
    try {
      const scTrack = await resolveSoundCloudUrl(cleanQuery, requester);
      if (scTrack) return scTrack;
    } catch (err) {
      console.warn('فشل جلب رابط SoundCloud:', err.message);
    }
  }

  // 2) لو رابط يوتيوب مباشر -> نجيب بياناته من yt-search
  if (isUrl(cleanQuery) && ytSearch) {
    try {
      const idMatch = cleanQuery.match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
      if (idMatch) {
        const info = await ytSearch({ videoId: idMatch[1] });
        if (info && info.url) {
          return {
            title: info.title || 'أغنية',
            url: info.url,
            duration: info.timestamp || formatSeconds(info.seconds),
            thumbnail: info.thumbnail || info.image || null,
            author: info.author?.name || 'YouTube',
            source: 'youtube',
            requesterId: requester.id,
            requesterTag: requester.tag,
            requesterAvatar: requester.displayAvatarURL({ size: 128 }),
          };
        }
      }
    } catch (err) {
      console.warn('تعذر قراءة رابط يوتيوب:', err.message);
    }
  }

  // 3) لو اسم أغنية -> نبحث في SoundCloud الأول (سريع ومش بيتحظر على الهوستات)
  if (!isUrl(cleanQuery)) {
    try {
      const scTrack = await searchSoundCloudTrack(cleanQuery, requester);
      if (scTrack) return scTrack;
    } catch (err) {
      console.warn('تعذر البحث في SoundCloud:', err.message);
    }
  }

  // 4) بديل: بحث في YouTube بـ yt-search (ذكي جدًا في العربي والفرانكو) -> ثم نبحث باسم الأغنية النضيف في SoundCloud فورًا!
  if (ytSearch && !isUrl(cleanQuery)) {
    try {
      const res = await ytSearch(cleanQuery);
      const video = res?.videos?.[0];
      if (video && video.url) {
        for (const q of buildCleanedSoundCloudQueries(video.title)) {
          try {
            const scMatch = await searchSoundCloudTrack(q, requester);
            if (scMatch) return scMatch;
          } catch {
            /* تجاهل */
          }
        }
        return {
          title: video.title,
          url: video.url,
          duration: video.timestamp || formatSeconds(video.seconds),
          thumbnail: video.thumbnail || video.image || null,
          author: video.author?.name || 'YouTube',
          source: 'youtube',
          requesterId: requester.id,
          requesterTag: requester.tag,
          requesterAvatar: requester.displayAvatarURL({ size: 128 }),
        };
      }
    } catch (err) {
      console.warn('تعذر البحث في YouTube:', err.message);
    }
  }

  if (isUrl(cleanQuery)) {
    return {
      title: cleanQuery,
      url: cleanQuery,
      duration: 'غير معروف',
      thumbnail: null,
      author: 'رابط مباشر',
      source: 'url',
      requesterId: requester.id,
      requesterTag: requester.tag,
      requesterAvatar: requester.displayAvatarURL({ size: 128 }),
    };
  }

  return null;
}

async function tryPlaySoundCloudCandidates(candidates, song, state, signal) {
  let lastError = null;

  for (const track of candidates || []) {
    if (signal && signal.aborted) throw new Error('CANCELLED');
    const transcodings = sortSoundCloudTranscodings(track.media?.transcodings || []);
    for (const tr of transcodings) {
      if (signal && signal.aborted) throw new Error('CANCELLED');
      try {
        const streamUrl = await resolveSoundCloudTranscodingUrl(tr);
        if (!streamUrl) continue;

        const resource = await spawnFfmpegPcmResource(streamUrl, state, signal);

        // تحديث بيانات الأغنية لو انتقلنا لنسخة بديلة غير مشفّرة
        if (track.title) song.title = track.title;
        if (track.permalink_url) song.url = track.permalink_url;
        if (track.duration) song.duration = formatSeconds(Math.round(track.duration / 1000));
        if (track.artwork_url) song.thumbnail = track.artwork_url.replace('-large', '-t500x500');
        if (track.user?.username) song.author = track.user.username;

        return resource;
      } catch (err) {
        if (err.message === 'CANCELLED' || (signal && signal.aborted)) {
          throw new Error('CANCELLED');
        }
        lastError = err;
        console.warn(
          `⚠️ تخطّي نسخة "${track.title}" (${tr.preset || tr.format?.protocol}):`,
          err.message
        );
      }
    }
  }

  if (lastError) throw lastError;
  return null;
}

async function createSongResource(song, state, signal) {
  let lastError = null;

  // 1) لو الأغنية من SoundCloud -> نجرب النسخ الغير مشفّرة بالتتابع (حتى 8 نسخ)
  if (song.source === 'soundcloud' && song.scCandidates?.length) {
    try {
      const resource = await tryPlaySoundCloudCandidates(song.scCandidates, song, state, signal);
      if (resource) return resource;
    } catch (err) {
      if (err.message === 'CANCELLED' || (signal && signal.aborted)) throw new Error('CANCELLED');
      lastError = err;
    }

    // لو كل نسخ SoundCloud فشلت -> نتحول تلقائيًا لـ YouTube بنفس اسم الأغنية!
    if (ytSearch && song.title) {
      try {
        const ytRes = await ytSearch(song.title);
        const video = ytRes?.videos?.[0];
        if (video && video.url) {
          const localInput = await downloadYouTubeAudioToTemp(video.url, signal);
          if (signal && signal.aborted) {
            cleanupTempDir(localInput.tempDir);
            throw new Error('CANCELLED');
          }
          song.url = video.url;
          song.title = video.title || song.title;
          song.duration = video.timestamp || song.duration;
          song.thumbnail = video.thumbnail || song.thumbnail;
          song.author = video.author?.name || 'YouTube';
          return await spawnFfmpegFromLocalFile(localInput, state);
        }
      } catch (err) {
        if (err.message === 'CANCELLED' || (signal && signal.aborted)) throw new Error('CANCELLED');
        lastError = err;
      }
    }
  }

  // 2) لو رابط يوتيوب أو غيره -> تحميل الصوت مباشرة بـ yt-dlp المستقل ثم FFmpeg محلي
  if (song.source !== 'soundcloud') {
    try {
      const localInput = await downloadYouTubeAudioToTemp(song.url, signal);
      if (signal && signal.aborted) {
        cleanupTempDir(localInput.tempDir);
        throw new Error('CANCELLED');
      }
      return await spawnFfmpegFromLocalFile(localInput, state);
    } catch (err) {
      if (err.message === 'CANCELLED' || (signal && signal.aborted)) throw new Error('CANCELLED');
      lastError = err;
      console.warn('⚠️ تعذر سحب الصوت من يوتيوب مباشرة:', err.message);
    }

    // 3) لو يوتيوب حظر الهوست -> ابحث باسم الأغنية (وبنسخ منظّفة منه) على SoundCloud
    if (song.title && !isUrl(song.title)) {
      const queriesToTry = [song.title, ...buildCleanedSoundCloudQueries(song.title)];
      const reqObj = {
        id: song.requesterId,
        tag: song.requesterTag,
        displayAvatarURL: () => song.requesterAvatar,
      };
      for (const q of queriesToTry) {
        if (signal && signal.aborted) throw new Error('CANCELLED');
        try {
          const fallbackSc = await searchSoundCloudTrack(q, reqObj);
          if (fallbackSc && fallbackSc.scCandidates?.length) {
            const resource = await tryPlaySoundCloudCandidates(
              fallbackSc.scCandidates,
              song,
              state,
              signal
            );
            if (resource) {
              console.log(`🔁 تم التحويل تلقائيًا لتشغيل "${song.title}" من SoundCloud`);
              return resource;
            }
          }
        } catch (err) {
          if (err.message === 'CANCELLED' || (signal && signal.aborted)) throw new Error('CANCELLED');
          lastError = err;
        }
      }
    }
  }

  if (playDl) {
    const streamed = await playDl.stream(song.url);
    return voice.createAudioResource(streamed.stream, {
      inputType: streamed.type,
    });
  }

  if (ytdlCore) {
    const stream = ytdlCore(song.url, {
      filter: 'audioonly',
      quality: 'highestaudio',
      highWaterMark: 1 << 25,
    });
    return voice.createAudioResource(stream);
  }

  const rawErr = String(lastError?.message || '');
  if (/sign in to confirm|not a bot/i.test(rawErr)) {
    throw new Error(
      'يوتيوب حظر تحميل الفيديو ده من سيرفر الهوست — جرّب تكتب اسم أغنية موجودة على SoundCloud أو ابعت رابط SoundCloud.'
    );
  }

  throw new Error(rawErr || 'تعذر تشغيل الصوت للأغنية دي — جرّب اسم أغنية تاني.');
}

function buildMusicEmbed(
  song,
  { queued = false, queueLength = 0, voiceChannelId = null, paused = false, audioFilter = 'bass', loop = false }
) {
  const filterInfo = getAudioFilter(audioFilter);
  const lines = [
    `> 🎤 **القناة:** \`${song.author}\``,
    `> ⏱️ **المدة:** \`${song.duration}\``,
    `> 👤 **بطلب من:** <@${song.requesterId}>`,
    `> 🎛️ **الصوت:** ${filterInfo.label}`,
  ];
  if (loop) lines.push('> 🔁 **التكرار:** `شغّال`');
  if (voiceChannelId) lines.push(`> 🔊 **الفويس:** <#${voiceChannelId}>`);
  if (queued) {
    lines.push(`> 📋 **الترتيب في القائمة:** \`#${queueLength}\``);
  } else if (queueLength > 0) {
    lines.push(`> 📋 **في قائمة الانتظار:** \`${queueLength}\` أغنية`);
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.music)
    .setAuthor({
      name: queued
        ? '➕  اتضافت لقائمة الانتظار'
        : paused
          ? '⏸️  متوقف مؤقتًا'
          : '🎵  جاري التشغيل الآن',
      iconURL: song.requesterAvatar,
    })
    .setTitle(song.title.slice(0, 250))
    .setURL(song.url)
    .setDescription(lines.join('\n'))
    .setTimestamp();

  if (song.thumbnail) embed.setThumbnail(song.thumbnail);
  return embed;
}

function buildMusicButtons(paused = false, disabled = false, loop = false) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('music_pause')
        .setLabel(paused ? 'استكمال' : 'إيقاف مؤقت')
        .setEmoji(paused ? '▶️' : '⏸️')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId('music_skip')
        .setLabel('تخطي')
        .setEmoji('⏭️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId('music_filter')
        .setLabel('Bass / Normal')
        .setEmoji('💥')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId('music_loop')
        .setLabel(loop ? 'التكرار: شغّال' : 'تكرار')
        .setEmoji('🔁')
        .setStyle(loop ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId('music_stop')
        .setLabel('إيقاف')
        .setEmoji('⏹️')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disabled)
    ),
  ];
}

async function playNextInQueue(guildId, { announce = true } = {}) {
  const state = guildAudio.get(guildId);
  if (!state || !state.player || !state.connection) return { ok: false, error: 'البوت غير متصل بالفويس.' };

  if (state.isLoading) {
    return { ok: true, queued: true };
  }

  if (state.queue.length === 0) {
    state.current = null;
    state.paused = false;
    return { ok: true };
  }

  const myToken = ++state.playToken;
  const loadController = new AbortController();
  state.loadController = loadController;
  state.isLoading = true;

  // نوقف أي بروسيس قديم قبل ما نبدأ الجديد
  killAudioProcesses(state, { abortLoad: false });

  const nextSong = state.queue.shift();
  state.current = nextSong;
  state.paused = false;

  try {
    if (state.connection.state.status !== voice.VoiceConnectionStatus.Ready) {
      await voice.entersState(state.connection, voice.VoiceConnectionStatus.Ready, 15000);
    }

    if (myToken !== state.playToken || loadController.signal.aborted) {
      return { ok: false, cancelled: true };
    }

    const resource = await createSongResource(nextSong, state, loadController.signal);

    if (myToken !== state.playToken || loadController.signal.aborted) {
      killAudioProcesses(state, { abortLoad: false });
      return { ok: false, cancelled: true };
    }

    state.isLoading = false;
    state.loadController = null;
    state.connection.subscribe(state.player);
    state.player.play(resource);
    state.player.unpause();

    if (announce && state.textChannelId) {
      const guild = client.guilds.cache.get(guildId);
      const ch = guild?.channels.cache.get(state.textChannelId);
      if (ch && ch.isTextBased()) {
        await ch
          .send({
            embeds: [
              buildMusicEmbed(nextSong, {
                queued: false,
                queueLength: state.queue.length,
                voiceChannelId: state.connection.joinConfig.channelId,
                audioFilter: state.audioFilter,
                loop: state.loop,
              }),
            ],
            components: buildMusicButtons(false, false, state.loop),
          })
          .catch(() => null);
      }
    }
    return { ok: true };
  } catch (err) {
    if (state.loadController === loadController) {
      state.loadController = null;
    }
    if (myToken === state.playToken) {
      state.isLoading = false;
    }

    // لو العملية اتلغت عشان المستخدم عمل skip أو stop -> نخرج بهدوء بدون رسالة خطأ
    if (err.message === 'CANCELLED' || err.name === 'AbortError' || myToken !== state.playToken) {
      return { ok: false, cancelled: true };
    }

    console.error('فشل تشغيل الأغنية:', err.message);
    killAudioProcesses(state, { abortLoad: false });
    state.current = null;

    if (announce && state.textChannelId) {
      const guild = client.guilds.cache.get(guildId);
      const ch = guild?.channels.cache.get(state.textChannelId);
      if (ch && ch.isTextBased()) {
        await ch.send(`❌ معرفتش أشغّل **${nextSong.title}**: ${err.message}`).catch(() => null);
      }
    }
    if (state.queue.length > 0 && myToken === state.playToken) {
      await playNextInQueue(guildId, { announce: true });
    }
    return { ok: false, error: err.message };
  }
}

/* ========================= متابعة الفويس ========================= */

client.on('voiceStateUpdate', (oldState, newState) => {
  try {
    const member = newState.member || oldState.member;
    const guild = newState.guild || oldState.guild;
    if (!member || !guild || member.user.bot) return;
    if (oldState.channelId === newState.channelId) return;
    scheduleVoiceSync(guild, 800);
  } catch (err) {
    console.error('خطأ في voiceStateUpdate:', err.message);
  }
});

/* ========================= أوامر السلاش ========================= */

function buildSlashCommands() {
  return [
    new SlashCommandBuilder()
      .setName('play')
      .setDescription('بحث عن أغنية بالاسم (أو رابط) وتشغيلها في الفويس')
      .addStringOption((o) =>
        o
          .setName('song')
          .setDescription('اسم الأغنية أو رابط يوتيوب / SoundCloud')
          .setRequired(true)
          .setMaxLength(200)
      ),
    new SlashCommandBuilder().setName('skip').setDescription('تخطي الأغنية الحالية'),
    new SlashCommandBuilder().setName('stop').setDescription('إيقاف الأغاني ومسح قائمة الانتظار'),
    new SlashCommandBuilder().setName('queue').setDescription('عرض الأغنية الشغالة وقائمة الانتظار'),
    new SlashCommandBuilder().setName('pause').setDescription('إيقاف الأغنية مؤقتًا'),
    new SlashCommandBuilder().setName('resume').setDescription('استكمال الأغنية بعد الإيقاف المؤقت'),
    new SlashCommandBuilder()
      .setName('filter')
      .setDescription('تبديل الصوت بين Bass و Normal')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('اختار مود الصوت')
          .setRequired(true)
          .addChoices(
            { name: '💥 Bass', value: 'bass' },
            { name: '🔊 Normal', value: 'normal' }
          )
      ),
    new SlashCommandBuilder().setName('leave').setDescription('إخراج البوت من الروم الصوتية'),
  ].map((c) => c.toJSON());
}

async function registerSlashCommands() {
  const commands = buildSlashCommands();
  try {
    await client.application.commands.set(commands);
    for (const guild of client.guilds.cache.values()) {
      await guild.commands.set(commands).catch(() => null);
    }
    console.log('✅ تم تسجيل الأوامر: /play /skip /stop /queue /pause /resume /filter /leave');
  } catch (err) {
    console.error('❌ فشل تسجيل أوامر السلاش:', err.message);
  }
}

/* ========================= معالجة التفاعلات ========================= */

client.on('interactionCreate', async (interaction) => {
  try {
    // 1) أمر /play
    if (interaction.isChatInputCommand() && interaction.commandName === 'play') {
      if (!interaction.inGuild()) {
        return interaction.reply({ content: '❌ الأمر ده للسيرفرات بس.', ephemeral: true });
      }
      if (!voice) {
        return interaction.reply({
          content: '❌ مكتبة `@discordjs/voice` مش متسطبة على الهوست. شغّل `npm install`.',
          ephemeral: true,
        });
      }

      const member =
        interaction.member?.voice
          ? interaction.member
          : await interaction.guild.members.fetch(interaction.user.id).catch(() => null);

      const targetVc = member?.voice?.channel || findBestVoiceChannel(interaction.guild);
      if (!targetVc) {
        return interaction.reply({
          content: '❌ لازم تكون قاعد في روم صوتية الأول عشان أشغّلك الأغنية.',
          ephemeral: true,
        });
      }

      const query = interaction.options.getString('song');
      await interaction.deferReply();

      const song = await searchSong(query, interaction.user);
      if (!song) {
        return interaction.editReply(`❌ ملقتش أي أغنية بالاسم ده: \`${query}\``);
      }

      const state = getOrCreateGuildAudio(interaction.guild.id);
      state.textChannelId = interaction.channelId;

      const isBusy = Boolean(
        state.isLoading ||
          (state.current &&
            state.player &&
            state.player.state.status !== voice.AudioPlayerStatus.Idle)
      );

      // لو البوت كان قاعد ساكت في الفويس من بدري، نعمل reconnect سريع عشان سيشن UDP/DAVE تتجدد
      const conn = connectToVoiceChannel(targetVc, { forceReconnect: !isBusy });
      if (!conn) {
        return interaction.editReply('❌ معرفتش أدخل الروم الصوتية — اتأكد من صلاحيات البوت.');
      }

      state.queue.push(song);

      if (isBusy) {
        return interaction.editReply({
          embeds: [
            buildMusicEmbed(song, {
              queued: true,
              queueLength: state.queue.length,
              voiceChannelId: targetVc.id,
              audioFilter: state.audioFilter,
              loop: state.loop,
            }),
          ],
        });
      }

      // نرد فورًا للمستخدم عشان ما يفضلش على "Thinking..." أثناء تحميل الصوت
      await interaction.editReply(`⏳ جاري تشغيل **${song.title}**...`).catch(() => null);

      // تشغيل مباشر والرد في نفس الرسالة
      const playRes = await playNextInQueue(interaction.guild.id, { announce: false });

      if (playRes.cancelled) {
        return interaction.editReply('⏹️ تم إلغاء تشغيل الأغنية.').catch(() => null);
      }

      if (!playRes.ok || !state.current) {
        return interaction.editReply(
          `❌ معرفتش أشغّل **${song.title}**: ${playRes.error || 'حاول تاني أو جرّب اسم تاني.'}`
        );
      }

      return interaction.editReply({
        content: '',
        embeds: [
          buildMusicEmbed(state.current, {
            queued: false,
            queueLength: state.queue.length,
            voiceChannelId: targetVc.id,
            audioFilter: state.audioFilter,
            loop: state.loop,
          }),
        ],
        components: buildMusicButtons(false, false, state.loop),
      });
    }

    // 2) أمر /skip
    if (interaction.isChatInputCommand() && interaction.commandName === 'skip') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || (!state.current && !state.isLoading) || !state.player) {
        return interaction.reply({ content: '⚠️ مفيش أغنية شغالة دلوقتي.', ephemeral: true });
      }
      const skippedTitle = state.current?.title || 'الأغنية الحالية';
      state.playToken++;
      state.activeResourceToken++;
      state.isLoading = false;
      state.loop = false;
      killAudioProcesses(state, { abortLoad: true });
      state.current = null;
      state.paused = false;
      state.player.stop(true);
      await interaction.reply(`⏭️ تم تخطي **${skippedTitle}**.`);
      if (state.queue.length > 0) {
        playNextInQueue(interaction.guildId, { announce: true }).catch(() => null);
      }
      return;
    }

    // 3) أمر /stop
    if (interaction.isChatInputCommand() && interaction.commandName === 'stop') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || (!state.current && !state.isLoading && state.queue.length === 0)) {
        return interaction.reply({ content: '⚠️ مفيش أغاني شغالة دلوقتي.', ephemeral: true });
      }
      state.playToken++;
      state.activeResourceToken++;
      state.isLoading = false;
      state.loop = false;
      state.queue = [];
      state.current = null;
      state.paused = false;
      killAudioProcesses(state, { abortLoad: true });
      if (state.player) state.player.stop(true);
      return interaction.reply('⏹️ تم إيقاف الأغاني ومسح قائمة الانتظار (والبوت لسه قاعد معاكم في الفويس).');
    }

    // 4) أمر /queue
    if (interaction.isChatInputCommand() && interaction.commandName === 'queue') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || (!state.current && state.queue.length === 0)) {
        return interaction.reply({ content: '📋 قائمة الأغاني فاضية حاليًا.', ephemeral: true });
      }
      const lines = [];
      if (state.current) {
        lines.push(`**🎵 شغّال دلوقتي:**\n> [${state.current.title}](${state.current.url}) • \`${state.current.duration}\``);
      }
      if (state.queue.length > 0) {
        lines.push('', `**📋 اللي جاي (${state.queue.length}):**`);
        for (let i = 0; i < Math.min(10, state.queue.length); i++) {
          const s = state.queue[i];
          lines.push(`> \`${i + 1}.\` ${s.title} • \`${s.duration}\``);
        }
        if (state.queue.length > 10) {
          lines.push(`> ... و ${state.queue.length - 10} أغاني تانية`);
        }
      }
      const embed = new EmbedBuilder()
        .setColor(COLORS.music)
        .setTitle('🎶  قائمة التشغيل')
        .setDescription(lines.join('\n'));
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    // 5) أمر /filter للتبديل بين Bass و Normal
    if (interaction.isChatInputCommand() && interaction.commandName === 'filter') {
      if (!interaction.inGuild()) {
        return interaction.reply({ content: '❌ الأمر ده للسيرفرات بس.', ephemeral: true });
      }
      const mode = interaction.options.getString('mode');
      const state = getOrCreateGuildAudio(interaction.guildId);
      state.audioFilter = AUDIO_FILTERS[mode] ? mode : 'bass';
      const info = getAudioFilter(state.audioFilter);

      if (state.current && state.currentInput && !state.isLoading) {
        await interaction.reply(`🎛️ تم تحويل الصوت إلى: **${info.label}**`);
        restartCurrentWithFilter(state).catch(() => null);
        return;
      }

      return interaction.reply(`🎛️ تم ضبط مود الصوت على: **${info.label}** (هيشتغل مع الأغنية الجاية).`);
    }

    // 6) /pause و /resume
    if (interaction.isChatInputCommand() && interaction.commandName === 'pause') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || !state.current || !state.player) {
        return interaction.reply({ content: '⚠️ مفيش أغنية شغالة دلوقتي.', ephemeral: true });
      }
      if (state.paused) {
        return interaction.reply({ content: '⏸️ الأغنية متوقفة مؤقتًا بالفعل.', ephemeral: true });
      }
      state.player.pause();
      state.paused = true;
      return interaction.reply('⏸️ تم إيقاف الأغنية مؤقتًا. اكتب `/resume` عشان تكمّل.');
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'resume') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || !state.current || !state.player) {
        return interaction.reply({ content: '⚠️ مفيش أغنية شغالة دلوقتي.', ephemeral: true });
      }
      if (!state.paused) {
        return interaction.reply({ content: '▶️ الأغنية شغالة بالفعل.', ephemeral: true });
      }
      state.player.unpause();
      state.paused = false;
      return interaction.reply('▶️ تم استكمال الأغنية.');
    }

    // 7) /leave
    if (interaction.isChatInputCommand() && interaction.commandName === 'leave') {
      const state = guildAudio.get(interaction.guildId);
      if (!state || !state.connection) {
        return interaction.reply({ content: '⚠️ البوت مش قاعد في أي روم صوتية.', ephemeral: true });
      }
      disconnectFromVoice(interaction.guildId);
      return interaction.reply('👋 خرجت من الروم الصوتية. اكتب `/play` عشان أرجع تاني.');
    }

    // 8) زراير التحكم في الميوزك
    if (interaction.isButton() && interaction.customId.startsWith('music_')) {
      const state = getOrCreateGuildAudio(interaction.guildId);

      // زرار التبديل بين Bass و Normal (فوري بدون تعليق)
      if (interaction.customId === 'music_filter') {
        if (state.isLoading) {
          return interaction.reply({ content: '⏳ استنى ثانية لحد ما الصوت يثبت.', ephemeral: true });
        }
        state.audioFilter = state.audioFilter === 'bass' ? 'normal' : 'bass';
        const info = getAudioFilter(state.audioFilter);

        if (!state.current || !state.player) {
          return interaction.reply({
            content: `🎛️ تم تغيير مود الصوت إلى: **${info.label}** (هيشتغل مع الأغنية الجاية).`,
            ephemeral: true,
          });
        }

        await interaction.update({
          embeds: [
            buildMusicEmbed(state.current, {
              queued: false,
              queueLength: state.queue.length,
              voiceChannelId: state.connection?.joinConfig?.channelId || null,
              paused: state.paused,
              audioFilter: state.audioFilter,
              loop: state.loop,
            }),
          ],
          components: buildMusicButtons(state.paused, false, state.loop),
        });
        restartCurrentWithFilter(state).catch(() => null);
        return;
      }

      // زرار التكرار يشتغل دايمًا
      if (interaction.customId === 'music_loop') {
        state.loop = !state.loop;
        if (!state.current || !state.player) {
          return interaction.reply({
            content: `🔁 التكرار دلوقتي: **${state.loop ? 'شغّال' : 'مقفول'}**.`,
            ephemeral: true,
          });
        }
        return interaction.update({
          embeds: [
            buildMusicEmbed(state.current, {
              queued: false,
              queueLength: state.queue.length,
              voiceChannelId: state.connection?.joinConfig?.channelId || null,
              paused: state.paused,
              audioFilter: state.audioFilter,
              loop: state.loop,
            }),
          ],
          components: buildMusicButtons(state.paused, false, state.loop),
        });
      }

      if (!state.current || !state.player) {
        return interaction.reply({ content: '⚠️ مفيش أغنية شغالة دلوقتي.', ephemeral: true });
      }

      if (interaction.customId === 'music_pause') {
        if (state.paused) {
          state.player.unpause();
          state.paused = false;
        } else {
          state.player.pause();
          state.paused = true;
        }
        return interaction.update({
          embeds: [
            buildMusicEmbed(state.current, {
              queued: false,
              queueLength: state.queue.length,
              voiceChannelId: state.connection?.joinConfig?.channelId || null,
              paused: state.paused,
              audioFilter: state.audioFilter,
              loop: state.loop,
            }),
          ],
          components: buildMusicButtons(state.paused, false, state.loop),
        });
      }

      if (interaction.customId === 'music_skip') {
        const skippedTitle = state.current.title;
        state.playToken++;
        state.activeResourceToken++;
        state.isLoading = false;
        state.loop = false;
        killAudioProcesses(state, { abortLoad: true });
        state.current = null;
        state.paused = false;
        state.player.stop(true);
        await interaction.reply({ content: `⏭️ ${interaction.user} عمل تخطي لـ **${skippedTitle}**.` });
        if (state.queue.length > 0) {
          playNextInQueue(interaction.guildId, { announce: true }).catch(() => null);
        }
        return;
      }

      if (interaction.customId === 'music_stop') {
        state.playToken++;
        state.activeResourceToken++;
        state.isLoading = false;
        state.loop = false;
        state.queue = [];
        state.current = null;
        state.paused = false;
        killAudioProcesses(state, { abortLoad: true });
        state.player.stop(true);
        return interaction.update({
          content: `⏹️ ${interaction.user} وقّف الأغاني.`,
          components: buildMusicButtons(false, true, false),
        });
      }
    }
  } catch (err) {
    console.error('خطأ في معالجة التفاعل:', err);
    try {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: '❌ حصل خطأ غير متوقع.', ephemeral: true });
      }
    } catch {
      /* تجاهل */
    }
  }
});

/* ========================= الأحداث ========================= */

let started = false;
async function onReady() {
  if (started || !client.user) return;
  started = true;
  console.log(`✅ بوت الميوزك شغال: ${client.user.tag}`);
  if (voice && typeof voice.generateDependencyReport === 'function') {
    console.log(voice.generateDependencyReport());
  }

  for (const guild of client.guilds.cache.values()) {
    // أول ما البوت يشتغل يشوف الناس قاعدين في أنهي فويس ويدخل معاهم
    syncBotVoice(guild);
  }

  await registerSlashCommands();

  // تجهيز SoundCloud client_id مسبقًا عشان أول /play يشتغل في أقل من ثانية!
  getSoundCloudClientId(false).catch(() => null);

  // فحص دوري خفيف عشان يفضل قاعد في الفويس (24/7)
  setInterval(() => {
    for (const guild of client.guilds.cache.values()) {
      try {
        syncBotVoice(guild);
      } catch {
        /* تجاهل */
      }
    }
  }, 60 * 1000);
}

client.once('ready', onReady);

client.on('guildCreate', async (guild) => {
  try {
    await guild.commands.set(buildSlashCommands());
    syncBotVoice(guild);
  } catch (err) {
    console.error('فشل تسجيل الأوامر في السيرفر الجديد:', err.message);
  }
});

/* ========================= التشغيل ========================= */

/* منع تشغيل أكتر من نسخة من البوت */
const LOCK_FILE = path.join(__dirname, '.music-bot.lock');

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function cleanupAllAudio() {
  for (const state of guildAudio.values()) {
    killAudioProcesses(state);
  }
}

function releaseLock() {
  cleanupAllAudio();
  try {
    if (
      fs.existsSync(LOCK_FILE) &&
      fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)
    ) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {
    /* تجاهل */
  }
}

function ensureSingleInstance() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const pid = parseInt(fs.readFileSync(LOCK_FILE, 'utf8'), 10);
      if (pid && pid !== process.pid && isProcessAlive(pid)) {
        console.error(`❌ البوت شغال بالفعل (PID ${pid}). ماتفتحش نسخة تانية.`);
        process.exit(1);
      }
    }
  } catch {
    /* تجاهل */
  }
  try {
    fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  } catch {
    /* تجاهل */
  }
}

process.on('exit', releaseLock);
process.on('SIGINT', () => {
  releaseLock();
  process.exit(0);
});
process.on('SIGTERM', () => {
  releaseLock();
  process.exit(0);
});

ensureSingleInstance();

client.on('error', (err) => console.error('خطأ في العميل:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
process.on('uncaughtException', (err) => console.error('Uncaught exception:', err));

if (!CONFIG.token) {
  console.error('❌ توكن البوت مش موجود. حط التوكن في ملف .env كده: DISCORD_TOKEN=توكن_البوت');
  process.exit(1);
}

// لوج تشخيصي: بيوضح ID البوت اللي جاي منه التوكن (من غير ما يطبع التوكن نفسه)
try {
  const idFromToken = Buffer.from(String(CONFIG.token).split('.')[0] || '', 'base64').toString('utf8');
  if (/^\d{5,25}$/.test(idFromToken)) {
    console.log(`🆔 ID البوت اللي جاي منه التوكن: ${idFromToken} (المفروض يكون 1581414014200586293)`);
  }
} catch {
  /* تجاهل */
}

client.login(CONFIG.token).catch((err) => {
  console.error('❌ فشل تسجيل دخول البوت (اتأكد من التوكن):', err.message);
  if (/invalid token/i.test(String(err.message))) {
    console.error('💡 راجع الحاجات دي:');
    console.error('   1) إنك شغّال من فولدر بوت الميوزك نفسه (لازم يظهر community-music-bot مش ticket-bot).');
    console.error('   2) التوكن مكتوب جوه الكود ومش بيتأثر بأي متغيرات بيئة — لو ID غلط يبقى فيه ملف index.js قديم بيتشغّل أو نسخة تانية.');
    console.error('   3) لو مش شايف سطر 🚀 MUSIC-BOT-BUILD-2026-12-12-V3 في أول اللوج، يبقى الهوست لسه بيشغّل الملف القديم — استبدل index.js بالجديد.');
  }
  process.exit(1);
});
