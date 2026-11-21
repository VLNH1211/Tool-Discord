const fs = require('fs');
const path = require('path');
const axios = require('axios');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'detectables_cache.json');
const PRESET_FILE = path.join(__dirname, '..', 'data', 'preset_games.json');

const POPULAR_PRESETS = [
  { id: "1402418586244612216", name: "Warframe", executable: "warframe.x64.exe" },
  { id: "1158877933042143272", name: "Counter-Strike 2", executable: "cs2.exe" },
  { id: "356875221078245376", name: "Minecraft", executable: "javaw.exe" },
  { id: "787443973538971748", name: "Cyberpunk 2077", executable: "cyberpunk2077.exe" },
  { id: "1402418436809953330", name: "ELDEN RING", executable: "eldenring.exe" },
  { id: "356875988589740042", name: "Dota 2", executable: "dota2.exe" },
  { id: "359510249486417920", name: "The Witcher 3: Wild Hunt", executable: "witcher3.exe" },
  { id: "1402418648332898466", name: "Red Dead Redemption 2", executable: "rdr2.exe" },
  { id: "1402418344912752671", name: "Terraria", executable: "terraria.exe" },
  { id: "359509387670192128", name: "Stardew Valley", executable: "Stardew Valley.exe" },
  { id: "356954277803065354", name: "Left 4 Dead 2", executable: "left4dead2.exe" },
  { id: "356888577310851072", name: "Team Fortress 2", executable: "hl2.exe" },
  { id: "356879032584896512", name: "Garry's Mod", executable: "gmod.exe" },
  { id: "1402417752404394125", name: "PAYDAY 2", executable: "payday2_win32_release.exe" },
  { id: "1124358970618953818", name: "Valheim", executable: "valheim.exe" },
  { id: "1145360", name: "Hades", executable: "Hades.exe" },
  { id: "1237101681695522867", name: "Hades II", executable: "hades2.exe" },
  { id: "359509007423242240", name: "The Sims 4", executable: "TS4_x64.exe" },
  { id: "363409643973771264", name: "7 Days to Die", executable: "7DaysToDie.exe" },
  { id: "358421669603311616", name: "Hearts of Iron IV", executable: "hoi4.exe" },
  { id: "363408909962182683", name: "Stellaris", executable: "stellaris.exe" },
  { id: "356954111901433856", name: "Cities: Skylines", executable: "cities.exe" },
  { id: "1402418075726254102", name: "Euro Truck Simulator 2", executable: "eurotrucks2.exe" },
  { id: "1402418337052622949", name: "Subnautica", executable: "Subnautica.exe" },
  { id: "358422126602223616", name: "Factorio", executable: "factorio.exe" },
  { id: "363413465584500737", name: "RimWorld", executable: "RimWorldWin64.exe" },
  { id: "1402418606364688549", name: "Slay the Spire", executable: "SlayTheSpire.exe" },
  { id: "363431029484027904", name: "Hollow Knight", executable: "hollow_knight.exe" },
  { id: "359508004078616586", name: "Don't Starve Together", executable: "dontstarve_steam_x64.exe" },
  { id: "359509759642042378", name: "Fallout 4", executable: "Fallout4.exe" },
  { id: "1163956401874403438", name: "Mount & Blade II: Bannerlord", executable: "Bannerlord.exe" },
  { id: "363413834301571072", name: "Sid Meier's Civilization VI", executable: "CivilizationVI.exe" },
  { id: "1402416796874834143", name: "Sekiro: Shadows Die Twice", executable: "sekiro.exe" },
  { id: "359509500199436288", name: "DARK SOULS III", executable: "DarkSoulsIII.exe" },
  { id: "356954176338788352", name: "Arma 3", executable: "arma3_x64.exe" },
  { id: "426526722322726912", name: "Project Zomboid", executable: "ProjectZomboid64.exe" },
  { id: "428054228511227914", name: "Deep Rock Galactic", executable: "FSD-Win64-Shipping.exe" },
  { id: "1402418087793528862", name: "Risk of Rain 2", executable: "Risk of Rain 2.exe" },
  { id: "477152881196269569", name: "Monster Hunter: World", executable: "MonsterHunterWorld.exe" },
  { id: "1402418103702524046", name: "Phasmophobia", executable: "Phasmophobia.exe" },
  { id: "648800", name: "Raft", executable: "Raft.exe" },
  { id: "1124351667882688662", name: "Green Hell", executable: "GH.exe" },
  { id: "1167674267748540516", name: "Lethal Company", executable: "Lethal Company.exe" },
  { id: "363413743335374859", name: "BeamNG.drive", executable: "BeamNG.drive.x64.exe" },
  { id: "425778010222886912", name: "Assetto Corsa", executable: "acs.exe" },
  { id: "443159611479031808", name: "No Man's Sky", executable: "NMS.exe" },
  { id: "1298284771922808903", name: "Satisfactory", executable: "FactoryGame-Win64-Shipping.exe" },
  { id: "434825944062296064", name: "Rust", executable: "RustClient.exe" },
  { id: "1402418233633669170", name: "Dead Cells", executable: "deadcells.exe" },
  { id: "1086077590891823134", name: "Baldur's Gate 3", executable: "bg3.exe" }
];

class DetectablesService {
  constructor() {
    this.games = [];
    this.validGames = [];
    this.isLoaded = false;
  }

  async init() {
    // 1. Try reading from local cache
    try {
      if (fs.existsSync(CACHE_FILE)) {
        const raw = fs.readFileSync(CACHE_FILE, 'utf-8');
        this.games = JSON.parse(raw);
        this._processGames();
        this.isLoaded = true;
        console.log(`[Detectables] Loaded ${this.validGames.length} valid games from local cache.`);
        // Refresh cache in background
        this.fetchFromDiscordCDN().catch(() => {});
        return;
      }
    } catch (e) {
      console.warn('[Detectables] Cache read error:', e.message);
    }

    // 2. Fetch from Discord CDN
    await this.fetchFromDiscordCDN();
  }

  async fetchFromDiscordCDN() {
    try {
      console.log('[Detectables] Downloading latest detectables database from Discord CDN...');
      const response = await axios.get('https://cdn.discordapp.com/detectables/games.json', {
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9168 Chrome/128.0.6613.186 Electron/32.2.2 Safari/537.36'
        }
      });

      if (Array.isArray(response.data) && response.data.length > 0) {
        this.games = response.data;
        this._processGames();
        this.isLoaded = true;
        console.log(`[Detectables] Successfully loaded and cached ${this.validGames.length} valid games.`);
        
        // Write cache safely
        fs.writeFileSync(CACHE_FILE, JSON.stringify(this.games), 'utf-8');
      }
    } catch (error) {
      console.error('[Detectables] Failed to download from Discord CDN:', error.message);
      if (this.validGames.length === 0) {
        this._fallbackToPresets();
      }
    }
  }

  _processGames() {
    this.validGames = [];
    for (const game of this.games) {
      if (!game || !game.id || !game.name) continue;

      let executable = null;
      if (Array.isArray(game.executables) && game.executables.length > 0) {
        // Prefer win32 executable or non-launcher
        const winExe = game.executables.find(e => e.os === 'win32' && !e.is_launcher);
        if (winExe && winExe.name) {
          executable = winExe.name;
        } else {
          const anyExe = game.executables.find(e => e.name);
          if (anyExe) executable = anyExe.name;
        }
      }

      if (!executable) {
        // If no executable in discord schema, generate a standard safe exe name
        const sanitized = game.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        executable = `${sanitized || 'game'}.exe`;
      }

      this.validGames.push({
        id: String(game.id),
        name: game.name,
        executable: executable,
        icon_hash: game.icon_hash || null
      });
    }
  }

  _fallbackToPresets() {
    console.log('[Detectables] Using built-in popular game presets.');
    this.validGames = POPULAR_PRESETS;
    this.isLoaded = true;
  }

  getPresets() {
    return POPULAR_PRESETS;
  }

  getAllGames() {
    return this.validGames;
  }

  getGameById(id) {
    return this.validGames.find(g => String(g.id) === String(id));
  }

  searchGames(query, limit = 50) {
    if (!query || typeof query !== 'string') return this.validGames.slice(0, limit);
    const q = query.toLowerCase().trim();
    const results = [];
    for (const g of this.validGames) {
      if (g.name.toLowerCase().includes(q) || g.executable.toLowerCase().includes(q) || g.id === q) {
        results.push(g);
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  getRandomUniqueGames(count = 100) {
    const pool = [...this.validGames];
    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, Math.min(count, pool.length));
  }
}

module.exports = new DetectablesService();
