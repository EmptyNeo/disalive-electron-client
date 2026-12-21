const path = require('node:path');
const { spawn } = require('node:child_process');
const discordRpc = require('./discord-rpc-bridge.cjs');
const localRpc = require('./local-rpc-server.cjs');

// Popular games matched by executable filename (lowercase) or optional title matcher
const KNOWN_GAMES = {
  'cs2.exe': { name: 'Counter-Strike 2', steamAppId: 730 },
  'csgo.exe': { name: 'Counter-Strike: Global Offensive', steamAppId: 730 },
  'dota2.exe': { name: 'Dota 2', steamAppId: 570 },
  'valorant-win64-shipping.exe': { name: 'VALORANT' },
  'valorant.exe': { name: 'VALORANT' },
  'league of legends.exe': { name: 'League of Legends' },
  'leagueoflegends.exe': { name: 'League of Legends' },
  'gta5.exe': { name: 'Grand Theft Auto V', steamAppId: 271590 },
  'gta5_enhanced.exe': { name: 'Grand Theft Auto V', steamAppId: 3240220 },
  'rdr2.exe': { name: 'Red Dead Redemption 2', steamAppId: 1174180 },
  'genshinimpact.exe': { name: 'Genshin Impact' },
  'starrail.exe': { name: 'Honkai: Star Rail' },
  'zenlesszonezero.exe': { name: 'Zenless Zone Zero' },
  'r5apex.exe': { name: 'Apex Legends', steamAppId: 1172470 },
  'r5apex_dx12.exe': { name: 'Apex Legends', steamAppId: 1172470 },
  'rustclient.exe': { name: 'Rust', steamAppId: 252490 },
  'robloxplayerbeta.exe': { name: 'Roblox' },
  'minecraft.windows.exe': { name: 'Minecraft' },
  'terraria.exe': { name: 'Terraria', steamAppId: 105600 },
  'eldenring.exe': { name: 'ELDEN RING', steamAppId: 1245620 },
  'cyberpunk2077.exe': { name: 'Cyberpunk 2077', steamAppId: 1091500 },
  'witcher3.exe': { name: 'The Witcher 3: Wild Hunt', steamAppId: 292030 },
  'overwatch.exe': { name: 'Overwatch 2', steamAppId: 2357570 },
  'fortniteclient-win64-shipping.exe': { name: 'Fortnite' },
  'escapefromtarkov.exe': { name: 'Escape from Tarkov' },
  'osu!.exe': { name: 'osu!' },
  'factorio.exe': { name: 'Factorio', steamAppId: 427520 },
  'stardew valley.exe': { name: 'Stardew Valley', steamAppId: 413150 },
  'lethal company.exe': { name: 'Lethal Company', steamAppId: 1966720 },
  'helldivers2.exe': { name: 'HELLDIVERS 2', steamAppId: 553850 },
  'bg3.exe': { name: "Baldur's Gate 3", steamAppId: 1086940 },
  'bg3_dx11.exe': { name: "Baldur's Gate 3", steamAppId: 1086940 },
  'aces.exe': { name: 'War Thunder', steamAppId: 236390 },
  'worldoftanks.exe': { name: 'World of Tanks' },
  'tslgame.exe': { name: 'PUBG: BATTLEGROUNDS', steamAppId: 578080 },
  'deadbydaylight-win64-shipping.exe': { name: 'Dead by Daylight', steamAppId: 381210 },
  'phasmophobia.exe': { name: 'Phasmophobia', steamAppId: 739630 },
  'subnautica.exe': { name: 'Subnautica', steamAppId: 264710 },
  'hollow_knight.exe': { name: 'Hollow Knight', steamAppId: 367520 },
  'geometrydash.exe': { name: 'Geometry Dash', steamAppId: 322170 },
  'eurotrucks2.exe': { name: 'Euro Truck Simulator 2', steamAppId: 227300 },
  'palworld-win64-shipping.exe': { name: 'Palworld', steamAppId: 1623730 },
  'valheim.exe': { name: 'Valheim', steamAppId: 892970 },
  'among us.exe': { name: 'Among Us', steamAppId: 945360 },
  'rocketleague.exe': { name: 'Rocket League', steamAppId: 252950 },
  'destiny2.exe': { name: 'Destiny 2', steamAppId: 1085660 },
  'warframe.x64.exe': { name: 'Warframe', steamAppId: 230410 },
  'dayz_x64.exe': { name: 'DayZ', steamAppId: 221100 },
  'dayz.exe': { name: 'DayZ', steamAppId: 221100 },
  'beamng.drive.x64.exe': { name: 'BeamNG.drive', steamAppId: 284160 },
  'raft.exe': { name: 'Raft', steamAppId: 648800 },
  'theforest.exe': { name: 'The Forest', steamAppId: 242760 },
  'sonsoftheforest.exe': { name: 'Sons Of The Forest', steamAppId: 1326470 },
  'deadlock.exe': { name: 'Deadlock', steamAppId: 1422450 },
  'project8.exe': { name: 'Deadlock', steamAppId: 1422450 },
  'marvel-win64-shipping.exe': { name: 'Marvel Rivals', steamAppId: 2767030 }
};

const steamMetaCache = new Map();
let monitor = null;
let buffer = '';
let config = { enabled: true, customGames: [], discordRpcEnabled: false, localRpcEnabled: true };
let onChange = () => {};
let currentActivity = null;
let detectedActivity = null;
let discordRpcOverlay = null;
let localRpcActivity = null;
let lastRaw = null;
let nonSteamClearTimer = null;

function steamCoverUrl(appId) {
  return appId > 0
    ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/capsule_231x87.jpg`
    : null;
}

async function resolveSteamMetadata(appId) {
  if (!appId || appId <= 0) return null;
  if (steamMetaCache.has(appId)) return steamMetaCache.get(appId);

  const fallback = { name: `Steam App #${appId}`, iconUrl: steamCoverUrl(appId) };
  steamMetaCache.set(appId, fallback);

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appId}&l=russian`, {
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (res.ok) {
      const json = await res.json();
      const entry = json?.[String(appId)];
      if (entry?.success && entry.data?.name) {
        const meta = {
          name: String(entry.data.name).trim(),
          iconUrl: entry.data.capsule_imagev5 || entry.data.header_image || steamCoverUrl(appId)
        };
        steamMetaCache.set(appId, meta);
        return meta;
      }
    }
  } catch (_) {}

  return fallback;
}

function matchSpecialRuntime(exeLower, title) {
  if ((exeLower === 'javaw.exe' || exeLower === 'java.exe') && /minecraft/i.test(title || '')) {
    return { name: 'Minecraft', exe: exeLower };
  }
  return null;
}

function matchCustomGame(exeLower) {
  if (!Array.isArray(config.customGames)) return null;
  for (const item of config.customGames) {
    const targetExe = String(item?.exe || '').trim().toLowerCase();
    const targetName = String(item?.name || '').trim();
    if (targetExe && targetName && targetExe === exeLower) {
      return { name: targetName, exe: targetExe };
    }
  }
  return null;
}

function extractSteamFolderName(exePath) {
  if (!exePath) return '';
  const match = /steamapps[\\/]common[\\/]([^\\/]+)/i.exec(exePath);
  return match ? match[1].trim() : '';
}

function recomputeAndEmit() {
  let next = null;

  if (config.enabled) {
    if (localRpcActivity) {
      next = { ...localRpcActivity };
    } else if (detectedActivity) {
      next = { ...detectedActivity };
      if (discordRpcOverlay) {
        if (discordRpcOverlay.details) next.details = discordRpcOverlay.details;
        if (discordRpcOverlay.state) next.state = discordRpcOverlay.state;
        if (discordRpcOverlay.startedAt) next.startedAt = discordRpcOverlay.startedAt;
      }
    } else if (discordRpcOverlay) {
      const fallbackName = (lastRaw?.title || discordRpcOverlay.details || '').trim().slice(0, 80);
      if (fallbackName) {
        next = {
          name: fallbackName,
          details: discordRpcOverlay.details && discordRpcOverlay.details !== fallbackName ? discordRpcOverlay.details : null,
          state: discordRpcOverlay.state || null,
          steamAppId: null,
          iconUrl: null,
          startedAt: discordRpcOverlay.startedAt || Date.now(),
          source: 'rpc'
        };
      }
    }
  }

  const prevSig = currentActivity
    ? `${currentActivity.name}|${currentActivity.steamAppId || 0}|${currentActivity.exe || ''}|${currentActivity.details || ''}|${currentActivity.state || ''}|${currentActivity.iconUrl || ''}`
    : '';
  const nextSig = next
    ? `${next.name}|${next.steamAppId || 0}|${next.exe || ''}|${next.details || ''}|${next.state || ''}|${next.iconUrl || ''}`
    : '';

  if (prevSig === nextSig) return;

  if (next && currentActivity && currentActivity.name === next.name && !next.startedAt) {
    currentActivity = { ...next, startedAt: currentActivity.startedAt };
  } else if (next) {
    currentActivity = { ...next, startedAt: next.startedAt || Date.now() };
  } else {
    currentActivity = null;
  }

  onChange(currentActivity);
}

function emitActivity(next) {
  detectedActivity = next ? { ...next } : null;
  recomputeAndEmit();
}

async function evaluateRawState(raw) {
  lastRaw = raw;
  if (!config.enabled) {
    emitActivity(null);
    return;
  }

  const steamAppId = Number(raw?.steamAppId) || 0;
  const exeLower = String(raw?.exe || '').trim().toLowerCase();
  const exePath = String(raw?.path || '');
  const title = String(raw?.title || '');

  // 1. Steam RunningAppID (highest accuracy, persists even when Alt-Tabbed)
  if (steamAppId > 0) {
    if (nonSteamClearTimer) {
      clearTimeout(nonSteamClearTimer);
      nonSteamClearTimer = null;
    }
    const folderName = extractSteamFolderName(exePath);
    const knownByExe = KNOWN_GAMES[exeLower];
    const initialName = knownByExe?.name || folderName || title || `Steam App #${steamAppId}`;
    const cached = steamMetaCache.get(steamAppId);
    emitActivity({
      name: cached?.name || initialName,
      exe: exeLower || null,
      steamAppId,
      iconUrl: cached?.iconUrl || steamCoverUrl(steamAppId),
      source: 'steam'
    });

    const resolved = await resolveSteamMetadata(steamAppId);
    if (resolved && lastRaw?.steamAppId === steamAppId && config.enabled) {
      emitActivity({
        name: resolved.name,
        exe: exeLower || null,
        steamAppId,
        iconUrl: resolved.iconUrl,
        source: 'steam'
      });
    }
    return;
  }

  // 2. Custom user-registered games
  const custom = matchCustomGame(exeLower);
  if (custom) {
    if (nonSteamClearTimer) { clearTimeout(nonSteamClearTimer); nonSteamClearTimer = null; }
    emitActivity({ name: custom.name, exe: custom.exe, steamAppId: null, iconUrl: null, source: 'custom' });
    return;
  }

  // 3. Built-in known games + special runtimes (e.g. Minecraft via javaw.exe)
  const known = KNOWN_GAMES[exeLower] || matchSpecialRuntime(exeLower, title);
  if (known) {
    if (nonSteamClearTimer) { clearTimeout(nonSteamClearTimer); nonSteamClearTimer = null; }
    emitActivity({
      name: known.name,
      exe: exeLower,
      steamAppId: known.steamAppId || null,
      iconUrl: known.steamAppId ? steamCoverUrl(known.steamAppId) : null,
      source: 'known'
    });
    return;
  }

  // 4. Not currently focused on a known game: keep non-Steam activity for 20s grace period on Alt-Tab
  if (currentActivity && currentActivity.source !== 'steam') {
    if (!nonSteamClearTimer) {
      nonSteamClearTimer = setTimeout(() => {
        nonSteamClearTimer = null;
        emitActivity(null);
      }, 20000);
    }
  } else {
    emitActivity(null);
  }
}

function handleLine(line) {
  if (!line) return;
  try {
    const parsed = JSON.parse(line);
    void evaluateRawState(parsed);
  } catch (_) {}
}

function start() {
  if (monitor || process.platform !== 'win32') return;
  const executable = path.join(__dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'), 'game-monitor.exe');
  try {
    monitor = spawn(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    monitor.stdout.setEncoding('utf8');
    monitor.stdout.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, end).trim());
        buffer = buffer.slice(end + 1);
      }
    });
    monitor.stdin.on('error', () => {});
    monitor.on('error', (error) => console.error('Game monitor:', error));
    monitor.on('close', () => {
      monitor = null;
      buffer = '';
    });
  } catch (error) {
    monitor = null;
    console.error('Game monitor start error:', error);
  }
}

function stop() {
  if (nonSteamClearTimer) {
    clearTimeout(nonSteamClearTimer);
    nonSteamClearTimer = null;
  }
  discordRpc.stop();
  localRpc.stop();
  discordRpcOverlay = null;
  localRpcActivity = null;
  if (monitor) {
    try { monitor.stdin.end(); } catch (_) {}
    try { monitor.kill(); } catch (_) {}
    monitor = null;
  }
  buffer = '';
  detectedActivity = null;
  recomputeAndEmit();
}

function configure(nextConfig = {}, callback = null) {
  if (typeof callback === 'function') {
    onChange = callback;
  }
  config = {
    enabled: nextConfig?.enabled !== false,
    customGames: Array.isArray(nextConfig?.customGames) ? nextConfig.customGames.slice(0, 50) : [],
    discordRpcEnabled: Boolean(nextConfig?.discordRpcEnabled),
    localRpcEnabled: nextConfig?.localRpcEnabled !== false
  };

  if (!config.enabled) {
    stop();
    return;
  }

  start();
  discordRpc.configure(config.discordRpcEnabled, (overlay) => {
    discordRpcOverlay = overlay || null;
    recomputeAndEmit();
  });
  localRpc.configure(config.localRpcEnabled, (activity) => {
    localRpcActivity = activity || null;
    recomputeAndEmit();
  });

  if (lastRaw) {
    void evaluateRawState(lastRaw);
  }
}

function getCurrentActivity() {
  return currentActivity;
}

module.exports = {
  configure,
  stop,
  getCurrentActivity
};
