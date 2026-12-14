(function registerMusicExtension(factory) {
  const token = document.currentScript?.dataset?.extensionToken || "";
  if (!token) throw new Error("Missing extension activation token");
  window.registerExtension(factory, token);
})(function (api) {
  const React = api.React;
  const { Button, HStack, VStack, Text, Slider, SliderTrack, SliderFilledTrack, SliderThumb, Input, Box } = api.ChakraUI;
  const host = api.getHostContext();

  // 内联 SVG 图标：用路径绘制，不依赖系统字体/emoji，避免显示成方框
  const SVG_PATHS = {
    prev: "M6 6h2v12H6zm3.5 6l8.5 6V6z",
    play: "M8 5v14l11-7z",
    pause: "M6 19h4V5H6v14zm8-14v14h4V5h-4z",
    next: "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z",
    list: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z",
    single: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z",
    shuffle: "M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z",
    volume: "M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z",
    muted: "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"
  };

  function icon(name) {
    return React.createElement("svg", {
      viewBox: "0 0 24 24", width: "16", height: "16",
      fill: "currentColor", "aria-hidden": "true", focusable: "false",
      style: { display: "block", flexShrink: 0 }
    }, React.createElement("path", { d: SVG_PATHS[name] }));
  }

  const MODE_LIST_LOOP = "list";
  const MODE_SINGLE_LOOP = "single";
  const MODE_RANDOM = "random";
  const modeText = {
    [MODE_LIST_LOOP]: "列表循环",
    [MODE_SINGLE_LOOP]: "单曲循环",
    [MODE_RANDOM]: "随机播放"
  };

  const STATE_FILE = "player-state.json";
  const RATE_OPTIONS = [0.5, 1, 1.5, 2];
  const DEFAULT_DIR = "";
  const DEFAULT_LOG_DIR = "";
  const FALLBACK_NAMES = [];
  const AUDIO_RE = /\.(mp3|flac|wav|m4a|aac|ogg|opus|wma)$/i;
  const GAME_LOG_RE = /^game_log_(\d+)\.log$/i;

  function displayName(fileName) {
    return String(fileName).replace(/\.(mp3|flac|wav|m4a|aac|ogg|opus|wma)$/i, "");
  }

  function toTracks(fileNames) {
    return fileNames.map(function (n) { return { name: n, label: displayName(n) }; });
  }

  function fallbackList() { return toTracks(FALLBACK_NAMES); }

  // Tauri v2 convertFileSrc: http://asset.localhost/<encodeURIComponent(path)>
  function assetUrl(dirPrefix, fileName) {
    const clean = String(dirPrefix || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const full = clean + "/" + String(fileName || "").replace(/^\/+/, "");
    return "http://asset.localhost/" + encodeURIComponent(full);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec)) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function logError(error) {
    try {
      if (host.actions.logger && typeof host.actions.logger.error === "function") {
        host.actions.logger.error("[music-player]", error);
      }
    } catch (_) {}
  }

  // 把字节数组（number[] / Uint8Array / ArrayBuffer）按指定编码解码为字符串
  function decodeBytes(bytes, enc) {
    try {
      let u8;
      if (bytes instanceof Uint8Array) u8 = bytes;
      else if (Array.isArray(bytes)) u8 = Uint8Array.from(bytes);
      else if (bytes && bytes.byteLength !== undefined) u8 = new Uint8Array(bytes);
      else return "";
      return new TextDecoder(enc).decode(u8);
    } catch (_) { return ""; }
  }

  // 解析 LRC 文本：支持一行多个时间标签、:mm:ss.xx / :mm:ss:xx
  function parseLrc(text) {
    if (typeof text !== "string" || !text) return [];
    const tagRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const result = [];
    String(text).split(/\r?\n/).forEach(function (line) {
      const tags = [];
      let m;
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(line)) !== null) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        let frac = 0;
        if (m[3]) frac = parseInt(String(m[3]).padEnd(3, "0").slice(0, 3), 10) / 1000;
        if (Number.isFinite(min) && Number.isFinite(sec)) tags.push(min * 60 + sec + frac);
      }
      if (!tags.length) return;
      const content = line.replace(tagRe, "").replace(/^\[[^\]]+\]/, "").trim();
      if (!content) return;
      tags.forEach(function (t) { result.push({ time: t, text: content }); });
    });
    result.sort(function (a, b) { return a.time - b.time; });
    return result;
  }

  function currentLyricIndex(lyrics, t) {
    let found = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].time <= t + 0.06) found = i;
      else break;
    }
    return found;
  }

  function MusicPlayerWidget() {
    const canPersist = typeof host.actions.readFile === "function" && typeof host.actions.writeFile === "function";
    const canInvoke = !!(host.actions && typeof host.actions.invoke === "function");

    const [dir, setDir] = React.useState(DEFAULT_DIR);
    const [list, setList] = React.useState(fallbackList);
    const [idx, setIdx] = React.useState(0);
    const [vol, setVol] = React.useState(0.7);
    const [playMode, setPlayMode] = React.useState(MODE_LIST_LOOP);
    const [rate, setRate] = React.useState(1);
    const [muted, setMuted] = React.useState(false);

    const [playing, setPlaying] = React.useState(false);
    const [currentTime, setCurrentTime] = React.useState(0);
    const [duration, setDuration] = React.useState(0);
    const [query, setQuery] = React.useState("");
    const [dirDraft, setDirDraft] = React.useState(DEFAULT_DIR);
    const [hydrated, setHydrated] = React.useState(false);
    const [scanning, setScanning] = React.useState(false);
    const [scanMsg, setScanMsg] = React.useState("");

    const [autoPauseOnGame, setAutoPauseOnGame] = React.useState(false);
    const [logDir, setLogDir] = React.useState(DEFAULT_LOG_DIR);
    const [logDirDraft, setLogDirDraft] = React.useState(DEFAULT_LOG_DIR);
    const [gameState, setGameState] = React.useState("进游戏暂停：关");

    const [lyrics, setLyrics] = React.useState([]);

    const audioRef = React.useRef(null);
    const positionRef = React.useRef(0);
    const pendingSeekRef = React.useRef(0);
    const playingRef = React.useRef(false);
    const flushRef = React.useRef(null);
    const latestRef = React.useRef({});
    const listRef = React.useRef(list);
    const idxRef = React.useRef(idx);
    const dirRef = React.useRef(dir);
    const autoPauseRef = React.useRef(autoPauseOnGame);
    const logDirRef = React.useRef(logDir);
    const gameRunningRef = React.useRef(false);
    const pausedByGameRef = React.useRef(false);
    const lyricsCacheRef = React.useRef({});

    playingRef.current = playing;
    listRef.current = list;
    idxRef.current = idx;
    dirRef.current = dir;
    autoPauseRef.current = autoPauseOnGame;
    logDirRef.current = logDir;
    latestRef.current = { list: list, idx: idx, vol: vol, playMode: playMode, rate: rate, muted: muted, dir: dir, autoPauseOnGame: autoPauseOnGame, logDir: logDir };

    function buildStateFile() {
      const cur = latestRef.current;
      return JSON.stringify({
        dir: cur.dir,
        idx: cur.idx,
        vol: cur.vol,
        mode: cur.playMode,
        rate: cur.rate,
        muted: cur.muted,
        position: positionRef.current,
        autoPauseOnGame: cur.autoPauseOnGame,
        logDir: cur.logDir
      });
    }

    async function flushState() {
      if (!canPersist) return;
      try {
        await host.actions.writeFile(STATE_FILE, buildStateFile());
      } catch (error) {
        logError(error);
      }
    }
    flushRef.current = flushState;

    // 扫描目录：plugin:fs|read_dir，返回文件名数组；成功返回数组，失败返回 null
    async function scanDir(targetDir) {
      if (!canInvoke) return null;
      try {
        const clean = String(targetDir || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
        const entries = await host.actions.invoke("plugin:fs|read_dir", { path: clean });
        if (!Array.isArray(entries)) return null;
        const names = entries
          .filter(function (e) { return e && e.isFile && typeof e.name === "string" && AUDIO_RE.test(e.name); })
          .map(function (e) { return e.name; })
          .sort(function (a, b) { return a.localeCompare(b, "zh-Hans-CN"); });
        return names;
      } catch (error) {
        logError(error);
        return null;
      }
    }

    // 读取并解析当前歌曲的歌词（同名 .lrc），带缓存与 GBK 回退
    async function loadLyrics(fileName) {
      if (!fileName || !canInvoke) return [];
      const key = String(dirRef.current || "") + "|" + fileName;
      if (Object.prototype.hasOwnProperty.call(lyricsCacheRef.current, key)) return lyricsCacheRef.current[key];
      const lrcName = String(fileName).replace(AUDIO_RE, ".lrc");
      const base = String(dirRef.current || "").trim().replace(/\/+$/, "");
      const path = base + "/" + lrcName;
      let bytes = null;
      try {
        bytes = await host.actions.invoke("plugin:fs|read_text_file", { path: path });
      } catch (_) {
        lyricsCacheRef.current[key] = [];
        return [];
      }
      let text = decodeBytes(bytes, "utf-8");
      if (text.indexOf("\uFFFD") >= 0) {
        const alt = decodeBytes(bytes, "gbk");
        if (alt && alt.indexOf("\uFFFD") < 0) text = alt;
      }
      const parsed = parseLrc(text);
      lyricsCacheRef.current[key] = parsed;
      return parsed;
    }

    // 检测游戏是否在运行：列日志目录拿 launchingId，逐个查询运行状态
    async function detectGameRunning() {
      if (!canInvoke || !logDirRef.current) return false;
      try {
        const base = String(logDirRef.current || DEFAULT_LOG_DIR).trim().replace(/\\/g, "/").replace(/\/+$/, "");
        const entries = await host.actions.invoke("plugin:fs|read_dir", { path: base });
        if (!Array.isArray(entries)) return false;
        const ids = entries
          .filter(function (e) { return e && e.isFile && typeof e.name === "string" && GAME_LOG_RE.test(e.name); })
          .map(function (e) { return Number(e.name.match(GAME_LOG_RE)[1]); })
          .filter(function (n) { return Number.isFinite(n); })
          .sort(function (a, b) { return b - a; })
          .slice(0, 8);
        for (let i = 0; i < ids.length; i++) {
          try {
            const state = await host.actions.invoke("retrieve_game_launching_state", { launchingId: ids[i] });
            if (state && typeof state === "object") return true;
          } catch (_) { /* 该 id 已不在运行队列，继续查下一个 */ }
        }
        return false;
      } catch (_) { return false; }
    }

    // 游戏状态轮询（每 2.5 秒）。只在开关开启时真正检测。
    async function tickGame() {
      if (!autoPauseRef.current) {
        if (gameRunningRef.current) gameRunningRef.current = false;
        return;
      }
      const running = await detectGameRunning();
      if (running === gameRunningRef.current) return;
      gameRunningRef.current = running;
      if (running) {
        setGameState("游戏运行中 · 已暂停音乐");
        if (playingRef.current && audioRef.current) {
          pausedByGameRef.current = true;
          audioRef.current.pause();
          setPlaying(false);
        }
      } else {
        setGameState("未检测到游戏");
        if (pausedByGameRef.current && audioRef.current && listRef.current.length) {
          pausedByGameRef.current = false;
          setPlaying(true);
          audioRef.current.play().catch(function (e) { logError(e); });
        } else {
          pausedByGameRef.current = false;
        }
      }
    }

    // 用扫描结果重建歌单，尽量保留当前播放曲目
    function applyScanned(names, currentDir) {
      if (!Array.isArray(names) || !names.length) return false;
      const fresh = toTracks(names);
      const curList = listRef.current;
      const curItem = curList[idxRef.current];
      let nextIdx = 0;
      if (curItem) {
        const found = fresh.findIndex(function (t) { return t.name === curItem.name; });
        if (found >= 0) nextIdx = found;
      }
      setList(fresh);
      setIdx(Math.min(nextIdx, fresh.length - 1));
      setDir(currentDir);
      return true;
    }

    // 启动时：先恢复设置，再自动扫描
    React.useEffect(() => {
      let cancelled = false;
      (async function () {
        if (canPersist) {
          try {
            const raw = await host.actions.readFile(STATE_FILE);
            if (raw && !cancelled) {
              const saved = JSON.parse(raw);
              if (typeof saved.dir === "string" && saved.dir) {
                setDir(saved.dir);
                setDirDraft(saved.dir);
                dirRef.current = saved.dir;
              }
              const pos = Number(saved.position);
              if (Number.isFinite(pos) && pos > 0) {
                positionRef.current = pos;
                pendingSeekRef.current = pos;
              }
              if (typeof saved.vol === "number") setVol(saved.vol);
              if ([MODE_LIST_LOOP, MODE_SINGLE_LOOP, MODE_RANDOM].indexOf(saved.mode) >= 0) setPlayMode(saved.mode);
              if (RATE_OPTIONS.indexOf(Number(saved.rate)) >= 0) setRate(Number(saved.rate));
              if (typeof saved.muted === "boolean") setMuted(saved.muted);
              if (typeof saved.autoPauseOnGame === "boolean") {
                setAutoPauseOnGame(saved.autoPauseOnGame);
                autoPauseRef.current = saved.autoPauseOnGame;
                setGameState(saved.autoPauseOnGame ? "进游戏暂停：开" : "进游戏暂停：关");
              }
              if (typeof saved.logDir === "string" && saved.logDir) {
                setLogDir(saved.logDir);
                setLogDirDraft(saved.logDir);
                logDirRef.current = saved.logDir;
              }
            }
          } catch (_) { /* 首次运行或存档损坏 */ }
        }
        if (!cancelled) setHydrated(true);

        const scanTarget = dirRef.current;
        if (!scanTarget) {
          if (!cancelled) setScanMsg("请先设置音乐文件夹路径，再点「应用」开始扫描");
        } else if (canInvoke) {
          if (!cancelled) setScanning(true);
          const names = await scanDir(scanTarget);
          if (cancelled) return;
          if (names && names.length) {
            applyScanned(names, scanTarget);
            setScanMsg("已自动扫描：" + names.length + " 首");
          } else {
            setScanMsg("自动扫描未成功，请检查音乐文件夹路径是否正确");
          }
          setScanning(false);
        } else {
          setScanMsg("当前启动器不支持自动扫描，请升级 SJMCL");
        }
      })();
      return function () { cancelled = true; };
    }, []);

    // 手动重新扫描
    const rescan = async () => {
      if (!canInvoke) { setScanMsg("当前启动器不支持自动扫描"); return; }
      setScanning(true);
      const target = String(dirDraft || "").trim().replace(/\\/g, "/");
      const clean = target.replace(/\/+$/, "");
      const names = await scanDir(clean);
      if (names && names.length) {
        applyScanned(names, clean + "/");
        setScanMsg("扫描完成：" + names.length + " 首");
      } else {
        setScanMsg("扫描失败：无法读取该目录（检查路径是否正确）");
      }
      setScanning(false);
    };

    // 设置变化写盘（只写设置，不写音频）
    React.useEffect(() => {
      if (!canPersist || !hydrated) return;
      let cancelled = false;
      (async function () { if (!cancelled) await flushState(); })();
      return function () { cancelled = true; };
    }, [dir, idx, vol, playMode, rate, muted, autoPauseOnGame, logDir, hydrated]);

    React.useEffect(() => {
      return function () { if (flushRef.current) flushRef.current(); };
    }, []);

    // 游戏状态轮询定时器
    React.useEffect(() => {
      const timer = setInterval(function () { tickGame(); }, 2500);
      return function () { clearInterval(timer); };
    }, []);

    // 当前歌曲切换时加载歌词
    React.useEffect(() => {
      let cancelled = false;
      const item = list[idx];
      if (!item) { setLyrics([]); return; }
      (async function () {
        const ls = await loadLyrics(item.name);
        if (!cancelled) setLyrics(ls);
      })();
      return function () { cancelled = true; };
    }, [idx, list, dir]);

    const resetPosition = () => {
      positionRef.current = 0;
      pendingSeekRef.current = 0;
      setCurrentTime(0);
    };

    const toggleMode = () => {
      const order = [MODE_LIST_LOOP, MODE_SINGLE_LOOP, MODE_RANDOM];
      const i = order.indexOf(playMode);
      setPlayMode(order[(i + 1) % order.length]);
    };

    const getNextIndex = () => {
      if (!list.length) return 0;
      if (playMode === MODE_SINGLE_LOOP) return idx;
      if (playMode === MODE_RANDOM) {
        let r;
        do { r = Math.floor(Math.random() * list.length); } while (list.length > 1 && r === idx);
        return r;
      }
      return (idx + 1) % list.length;
    };

    const getPrevIndex = () => {
      if (!list.length) return 0;
      if (playMode === MODE_SINGLE_LOOP) return idx;
      if (playMode === MODE_RANDOM) return Math.floor(Math.random() * list.length);
      return (idx - 1 + list.length) % list.length;
    };

    const toggle = () => {
      if (!audioRef.current || !list.length) return;
      if (playing) audioRef.current.pause();
      else audioRef.current.play().catch(function (e) { logError(e); });
      setPlaying(!playing);
    };

    const next = () => { resetPosition(); setIdx(getNextIndex()); };
    const prev = () => { resetPosition(); setIdx(getPrevIndex()); };

    const seek = (val) => {
      if (audioRef.current) {
        audioRef.current.currentTime = val;
        positionRef.current = val;
        pendingSeekRef.current = 0;
        setCurrentTime(val);
        if (flushRef.current) flushRef.current();
      }
    };

    const selectSong = (i) => {
      if (i === idx) return;
      resetPosition();
      setIdx(i);
    };

    const toggleRate = () => {
      const i = RATE_OPTIONS.indexOf(rate);
      setRate(RATE_OPTIONS[(i + 1) % RATE_OPTIONS.length]);
    };

    const toggleMuted = () => setMuted(!muted);

    const toggleAutoPause = () => {
      const nextVal = !autoPauseOnGame;
      setAutoPauseOnGame(nextVal);
      autoPauseRef.current = nextVal;
      if (!nextVal) {
        gameRunningRef.current = false;
        pausedByGameRef.current = false;
        setGameState("进游戏暂停：关");
      } else {
        setGameState("进游戏暂停：开 · 检测中…");
        tickGame();
      }
    };

    const applyLogDir = () => {
      const v = String(logDirDraft || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
      if (!v) return;
      setLogDir(v + "/");
      logDirRef.current = v + "/";
      gameRunningRef.current = false;
    };

    // 视图层移除（下次扫描会按磁盘恢复）
    const removeSong = (i) => {
      const nextList = list.filter(function (_, j) { return j !== i; });
      let nextIdx = idx;
      if (i < idx) nextIdx = idx - 1;
      else if (i === idx) nextIdx = Math.min(idx, nextList.length - 1);
      setList(nextList);
      setIdx(Math.max(0, nextIdx));
      if (i === idx) resetPosition();
      if (!nextList.length) { setPlaying(false); setDuration(0); }
      setScanMsg("已从列表移除；点「重新扫描」会恢复");
    };

    const clearList = () => {
      setList([]);
      setIdx(0);
      setCurrentTime(0);
      setDuration(0);
      setPlaying(false);
      setQuery("");
      positionRef.current = 0;
      pendingSeekRef.current = 0;
      setScanMsg("列表已清空；点「重新载入」或「重新扫描」可从磁盘恢复");
    };

    const restoreAll = () => {
      // 通用版没有内置歌单，从已设置的目录重新扫描恢复
      rescan();
    };

    const applyDir = () => {
      const v = String(dirDraft || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
      if (!v) return;
      setDir(v + "/");
      resetPosition();
      (async function () {
        setScanning(true);
        const names = await scanDir(v);
        if (names && names.length) {
          applyScanned(names, v + "/");
          setScanMsg("已切换到新目录：" + names.length + " 首");
        } else {
          setScanMsg("新目录无可播放音频或读取失败");
        }
        setScanning(false);
      })();
    };

    // 播放源切换
    React.useEffect(() => {
      if (!audioRef.current || !list.length) return;
      const aud = audioRef.current;
      const item = list[idx] || list[0];
      const url = assetUrl(dir, item.name);
      aud.src = url;
      aud.volume = vol;
      aud.muted = muted;
      aud.playbackRate = rate;
      aud.load();

      const onLoaded = () => {
        const dur = aud.duration || 0;
        setDuration(dur);
        const pos = pendingSeekRef.current;
        if (pos > 0 && dur > 0) {
          const target = Math.min(pos, Math.max(0, dur - 1));
          aud.currentTime = target;
          positionRef.current = target;
          pendingSeekRef.current = 0;
          setCurrentTime(target);
        }
      };
      const onTime = () => {
        const t = aud.currentTime || 0;
        setCurrentTime(t);
        positionRef.current = t;
      };
      const onEnd = () => { resetPosition(); next(); };
      const onPlay = () => setPlaying(true);
      const onPause = () => { setPlaying(false); if (flushRef.current) flushRef.current(); };
      const onError = () => { setPlaying(false); };

      aud.addEventListener("loadedmetadata", onLoaded);
      aud.addEventListener("timeupdate", onTime);
      aud.addEventListener("ended", onEnd);
      aud.addEventListener("play", onPlay);
      aud.addEventListener("pause", onPause);
      aud.addEventListener("error", onError);

      if (playing) aud.play().catch(function (e) { logError(e); });

      return () => {
        aud.removeEventListener("loadedmetadata", onLoaded);
        aud.removeEventListener("timeupdate", onTime);
        aud.removeEventListener("ended", onEnd);
        aud.removeEventListener("play", onPlay);
        aud.removeEventListener("pause", onPause);
        aud.removeEventListener("error", onError);
      };
    }, [idx, list, dir, playMode]);

    React.useEffect(() => { if (audioRef.current) audioRef.current.volume = vol; }, [vol]);
    React.useEffect(() => { if (audioRef.current) audioRef.current.muted = muted; }, [muted]);
    React.useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = rate; }, [rate]);

    const keyword = query.trim().toLowerCase();
    const visible = list
      .map(function (item, i) { return { item: item, i: i }; })
      .filter(function (entry) { return !keyword || entry.item.label.toLowerCase().indexOf(keyword) >= 0 || entry.item.name.toLowerCase().indexOf(keyword) >= 0; });

    const lyricIdx = currentLyricIndex(lyrics, currentTime);
    const lyricWindow = lyricIdx >= 0 ? lyrics.slice(Math.max(0, lyricIdx - 1), lyricIdx + 4) : lyrics.slice(0, 4);

    return React.createElement(VStack, { align: "stretch", spacing: 3 },
      React.createElement(Text, { fontWeight: "bold" }, "音乐播放器（本地音乐·自动扫描）"),
      React.createElement(HStack, { justify: "space-between" },
        React.createElement(Text, { fontSize: "xs", color: "gray.500" }, "设置音乐文件夹后自动扫描，新歌自动加入"),
        React.createElement(Text, { fontSize: "xs", color: scanning ? "orange.500" : "gray.500" }, scanning ? "扫描中…" : "")
      ),

      React.createElement(HStack, { spacing: 2 },
        React.createElement(Input, {
          size: "sm",
          value: dirDraft,
          onChange: function (e) { setDirDraft(e.target.value); },
          placeholder: "填音乐文件夹路径，例如 D:/Music"
        }),
        React.createElement(Button, { size: "sm", onClick: applyDir }, "应用"),
        React.createElement(Button, { size: "sm", onClick: rescan, isDisabled: scanning }, "重新扫描")
      ),
      scanMsg ? React.createElement(Text, { fontSize: "xs", color: "blue.500" }, scanMsg) : null,

      React.createElement(HStack, { spacing: 2 },
        React.createElement(Button, {
          size: "sm",
          colorScheme: autoPauseOnGame ? "green" : "gray",
          onClick: toggleAutoPause
        }, autoPauseOnGame ? "进游戏暂停：开" : "进游戏暂停：关"),
        React.createElement(Text, { fontSize: "xs", color: gameRunningRef.current ? "orange.500" : "gray.500" }, gameState)
      ),
      autoPauseOnGame ? React.createElement(HStack, { spacing: 2 },
        React.createElement(Input, {
          size: "sm", value: logDirDraft,
          onChange: function (e) { setLogDirDraft(e.target.value); },
          placeholder: "SJMCL 日志目录"
        }),
        React.createElement(Button, { size: "sm", onClick: applyLogDir }, "设置")
      ) : null,

      React.createElement(Text, { fontSize: "sm" }, list.length ? `当前：${(list[idx] || list[0]).label}` : "播放列表为空"),

      React.createElement(Box, { maxH: "104px", overflowY: "auto", bg: "blackAlpha.50", borderRadius: "md", px: 2, py: 1 },
        lyricWindow.length
          ? React.createElement(VStack, { align: "stretch", spacing: 0 },
              ...lyricWindow.map(function (ln, k) {
                const gi = Math.max(0, lyricIdx - 1) + k;
                const isCur = lyricIdx >= 0 && gi === lyricIdx;
                return React.createElement(Text, {
                  key: gi + "-" + ln.time,
                  fontSize: "sm",
                  color: isCur ? "blue.500" : "gray.500",
                  fontWeight: isCur ? "bold" : "normal"
                }, ln.text);
              })
            )
          : React.createElement(Text, { fontSize: "xs", color: "gray.500" }, "这首歌曲暂无歌词")
      ),

      React.createElement(Slider, {
        min: 0, max: duration || 1, step: 0.1, value: currentTime, onChange: seek
      },
        React.createElement(SliderTrack, null, React.createElement(SliderFilledTrack, null)),
        React.createElement(SliderThumb, null)
      ),
      React.createElement(HStack, { justify: "space-between" },
        React.createElement(Text, { fontSize: "xs" }, formatTime(currentTime)),
        React.createElement(Text, { fontSize: "xs" }, formatTime(duration))
      ),

      React.createElement(HStack, { spacing: 2, align: "center" },
        React.createElement(Button, { size: "sm", w: "38px", px: 0, title: "上一首", "aria-label": "上一首", onClick: prev }, icon("prev")),
        React.createElement(Button, { size: "sm", w: "38px", px: 0, colorScheme: "blue", title: playing ? "暂停" : "播放", "aria-label": playing ? "暂停" : "播放", onClick: toggle }, icon(playing ? "pause" : "play")),
        React.createElement(Button, { size: "sm", w: "38px", px: 0, title: "下一首", "aria-label": "下一首", onClick: next }, icon("next")),
        React.createElement(Button, { size: "sm", w: "38px", px: 0, title: modeText[playMode], "aria-label": modeText[playMode], onClick: toggleMode },
          icon(playMode === MODE_LIST_LOOP ? "list" : playMode === MODE_SINGLE_LOOP ? "single" : "shuffle")
        ),
        React.createElement(Button, { size: "sm", w: "38px", px: 0, title: muted ? "取消静音" : "静音", "aria-label": muted ? "取消静音" : "静音", onClick: toggleMuted }, icon(muted ? "muted" : "volume")),
        React.createElement(Button, { size: "sm", w: "54px", px: 0, title: `倍速 ${rate}x（点击切换）`, "aria-label": "倍速", onClick: toggleRate }, `${rate}x`)
      ),

      React.createElement(Text, { fontSize: "sm" }, "音量"),
      React.createElement(Slider, { min: 0, max: 1, step: 0.01, value: vol, onChange: setVol },
        React.createElement(SliderTrack, null, React.createElement(SliderFilledTrack, null)),
        React.createElement(SliderThumb, null)
      ),

      React.createElement(HStack, { spacing: 2 },
        React.createElement(Input, {
          size: "sm", placeholder: "搜索歌曲", value: query,
          onChange: function (e) { setQuery(e.target.value); }
        }),
        React.createElement(Button, { size: "sm", isDisabled: !list.length, onClick: clearList }, "清空"),
        React.createElement(Button, { size: "sm", onClick: restoreAll }, "重新载入")
      ),

      React.createElement(HStack, { justify: "space-between" },
        React.createElement(Text, { fontSize: "sm", fontWeight: "medium" }, "播放列表"),
        React.createElement(Text, { fontSize: "xs" }, `${visible.length}/${list.length}`)
      ),
      React.createElement(Box, { maxH: "160px", overflowY: "auto" },
        React.createElement(VStack, { align: "stretch", spacing: 1 },
          ...(visible.length ? visible.map(function (entry) {
            const item = entry.item;
            const i = entry.i;
            return React.createElement(Box, {
              key: item.name + "-" + i,
              px: 2, py: 1, borderRadius: "md",
              bg: i === idx ? "blue.600" : "transparent",
              color: i === idx ? "white" : "inherit",
              cursor: "pointer",
              onClick: function () { selectSong(i); }
            },
              React.createElement(HStack, { justify: "space-between" },
                React.createElement(Text, { fontSize: "sm", noOfLines: 1 }, item.label),
                React.createElement(Button, {
                  size: "xs",
                  onClick: function (e) {
                    if (e && e.stopPropagation) e.stopPropagation();
                    removeSong(i);
                  }
                }, "删")
              )
            );
          }) : [React.createElement(Text, { key: "empty", fontSize: "xs", color: "gray.500" }, "列表为空，请先设置音乐文件夹并点「应用」")])
        )
      ),

      React.createElement(Text, { fontSize: "xs", color: "gray.500" },
        "说明：删/清空只改当前列表，不删除磁盘音乐文件；歌词取同名 .lrc；进游戏暂停需开启开关并设置日志目录"
      ),

      React.createElement("audio", { ref: audioRef, preload: "metadata" })
    );
  }

  return {
    homeWidget: {
      title: "音乐播放器",
      defaultWidth: 460,
      minWidth: 300,
      Component: MusicPlayerWidget
    }
  };
});
