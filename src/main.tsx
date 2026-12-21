import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { motion, AnimatePresence } from 'motion/react';
import allQuestions from './data/questions.json';
import questionSets from './data/question-sets.json';
import { Cave3D, hasWebGL, type CaveControl } from './Cave3D';
import './style.css';

type Choice = { label: string; emoji?: string; image?: string; big?: string };
type RawQuestion = { id: number; genre: string; question: string; choices: Choice[]; answer: number };
type Question = { id: number; question: string; choices: Choice[]; answer: number };
type Phase = 'title' | 'intro' | 'question' | 'suspense' | 'forward' | 'feint' | 'rescue' | 'fall' | 'gameover' | 'clear';

// 正解時に「一度落ちて助かる」演出が出る確率(直前の問題で出ていたら下げる)。?rescue=1 で必ず発動、?rescue=0 で無効
const RESCUE_P = 0.25;
const RESCUE_P_AFTER = 0.08;
const RESCUE_QUERY = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('rescue') : null;
const TIME_LIMIT_SEC = 15; // 1問の制限時間(秒)
const TIME_LIMIT = TIME_LIMIT_SEC * 1000;
const FEINT_INDEX = 3; // 4問目
const SUSPENSE_MS = 5000; // 選択後の溜め
const PHASE_MS = { forward: 1500, feint: 4300, fall: 4400 };

// BGM は1つのインスタンスを使い回す(リトライしても二重再生しない)
const bgm = new Audio(`${import.meta.env.BASE_URL}maou_bgm_fantasy12.mp3`);
bgm.loop = true;
const BGM_VOLUME = 0.4;
const BGM_FADE_MS = 500; // GAME OVER / CLEARED でのフェードアウト
bgm.volume = BGM_VOLUME;
let bgmStopped = false; // 結果表示で止めたあと、再開(一時停止からの復帰)で勝手に鳴り直さないための印
let bgmFade = 0;
const startBgm = () => {
  if (bgmStopped) return;
  if (bgm.paused) void bgm.play().catch(() => {});
};
const fadeOutBgm = () => {
  if (bgmStopped) return;
  bgmStopped = true;
  const t0 = performance.now();
  const from = bgm.volume;
  cancelAnimationFrame(bgmFade);
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / BGM_FADE_MS);
    bgm.volume = from * (1 - k);
    if (k < 1) bgmFade = requestAnimationFrame(step);
    else bgm.pause();
  };
  bgmFade = requestAnimationFrame(step);
};
const restartBgm = () => {
  // リトライ/タイトルからの開始: 最初から再生し直す(二重再生にならない)
  cancelAnimationFrame(bgmFade);
  bgmStopped = false;
  bgm.volume = BGM_VOLUME;
  bgm.currentTime = 0;
  startBgm();
};
// 効果音。iOS 対策で開始操作内に無音で一度再生して解錠する
const mkSfx = (f: string) => new Audio(`${import.meta.env.BASE_URL}${f}`);
const sfxCorrect = mkSfx('correct.mp3');
const sfxIncorrect = mkSfx('incorrect.mp3');
const sfxFall = mkSfx('falling-whistle.mp3'); // 崖を越えて落下開始
const sfxSplash = mkSfx('splash.mp3'); // 溶岩へ突入
const sfxGameOver = mkSfx('game-over.m4a'); // ファイブボンバーのゲームオーバー音の最後の8秒
// ゲームオーバー音: 要素音量は上限 1.0、さらに WebAudio の GainNode でブースト(DynamicsCompressor でクリップ防止)
const GAMEOVER_VOLUME = 1.0;
const GAMEOVER_GAIN = 1.8;
sfxGameOver.volume = GAMEOVER_VOLUME;
const allSfx = [sfxCorrect, sfxIncorrect, sfxFall, sfxSplash, sfxGameOver];
// カウントダウンのビープ(WebAudio。ファイブボンバーから移植)。残り10〜6秒は 784Hz、5秒以下は 1175Hz + 少し大きく
// 音量(gain)。BGM(0.4)に埋もれないよう大きめ。sine のままピークが 1.0 を超えない範囲
const BEEP_GAIN_NORMAL = 0.55; // 残り10〜6秒
const BEEP_GAIN_URGENT = 0.75; // 残り5秒以下
let countdownCtx: AudioContext | null = null;
let beepMuted = false;
let gameOverRouted = false;
const routeGameOver = (ctx: AudioContext) => {
  if (gameOverRouted) return;
  gameOverRouted = true;
  try {
    const src = ctx.createMediaElementSource(sfxGameOver);
    const gain = ctx.createGain();
    gain.gain.value = GAMEOVER_GAIN;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6;
    comp.knee.value = 6;
    comp.ratio.value = 12;
    comp.attack.value = 0.003;
    comp.release.value = 0.1;
    src.connect(gain).connect(comp).connect(ctx.destination);
  } catch {
    gameOverRouted = false; // 失敗時は素の要素音量(1.0)で鳴る
  }
};
const initCountdownAudio = () => {
  try {
    countdownCtx ||= new AudioContext();
    routeGameOver(countdownCtx);
    if (countdownCtx.state === 'suspended') void countdownCtx.resume().catch(() => {});
  } catch {
    /* 非対応環境では鳴らさない */
  }
};
const beep = (seconds: number) => {
  const ctx = countdownCtx;
  if (!ctx || ctx.state !== 'running' || beepMuted) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(seconds <= 5 ? 1175 : 784, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(seconds <= 5 ? BEEP_GAIN_URGENT : BEEP_GAIN_NORMAL, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  } catch {
    /* ignore */
  }
};

const unlockSfx = () =>
  allSfx.forEach((a) => {
    const vol = a.volume;
    a.volume = 0;
    void a.play().then(() => {
      a.pause();
      a.currentTime = 0;
      a.volume = vol;
    }).catch(() => {
      a.volume = vol;
    });
  });
const playAudio = (a: HTMLAudioElement) => {
  a.currentTime = 0;
  void a.play().catch(() => {});
};
const playSfx = (ok: boolean) => playAudio(ok ? sfxCorrect : sfxIncorrect);
const stopAllSfx = () => allSfx.forEach((a) => {
  a.pause();
  a.currentTime = 0;
});
let resumeSfxList: HTMLAudioElement[] = [];
const pauseSfx = () => {
  resumeSfxList = allSfx.filter((a) => !a.paused && !a.ended);
  resumeSfxList.forEach((a) => a.pause());
};
const resumeSfx = () => {
  resumeSfxList.forEach((a) => void a.play().catch(() => {}));
  resumeSfxList = [];
};
const onCave3dCue = (cue: 'fall' | 'impact' | 'arrive' | 'rescued' | 'rescueEnd') => {
  if (cue === 'rescued') {
    sfxFall.pause(); // 着水音は鳴らさず、助かった瞬間に正解音
    playSfx(true);
  } else if (cue === 'rescueEnd') return;
  else if (cue === 'arrive') playSfx(true); // CLEARED 表示の合図(正解音を流用)
  else if (cue === 'fall') playAudio(sfxFall);
  else {
    sfxFall.pause();
    playAudio(sfxSplash);
    window.setTimeout(() => playSfx(false), 350); // 着水音のあとに不正解音
  }
};

// 一時停止に対応したタイマー。停止中は経過時間を保持し、再開時に残りだけ待つ
const usePausableTimeout = (active: boolean, key: string, ms: number, paused: boolean, cb: () => void) => {
  const cbRef = useRef(cb);
  cbRef.current = cb;
  const st = useRef({ key: '', elapsed: 0 });
  useEffect(() => {
    if (!active || paused) return;
    if (st.current.key !== key) st.current = { key, elapsed: 0 };
    const t0 = performance.now();
    const id = window.setTimeout(() => cbRef.current(), Math.max(0, ms - st.current.elapsed));
    return () => {
      clearTimeout(id);
      st.current.elapsed += performance.now() - t0;
    };
  }, [active, paused, key, ms]);
};

// ---- 問題提示の演出(時間駆動。一時停止に対応するため motion ではなく自前のクロックで動かす) ----
const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SIGN_DROP_S = 0.5; // タイプ開始(看板が降りてくる間)
const CARD_GAP_S = 0.16; // 左右カードの時間差
const CARD_DONE_S = 0.8; // 右カードが入りきるまで
const FWD_GLOW_S = 0.7; // 正解カードが光る時間(その後に流れて切替)
const typeSpeed = (len: number) => Math.min(0.07, 1.6 / Math.max(1, len)); // 秒/文字(長文は速くして上限1.6秒)
const introLayout = (len: number) => {
  const typeEnd = SIGN_DROP_S + len * typeSpeed(len);
  const cardStart = typeEnd + 0.15;
  return { typeEnd, cardStart, total: cardStart + CARD_GAP_S + CARD_DONE_S };
};
/** 0→1 に行き過ぎて戻る(バウンド付きで止まる)曲線。t は秒 */
const spring = (t: number) => (t <= 0 ? 0 : 1 - Math.exp(-6 * t) * Math.cos(10 * t));

/** 一時停止に対応した経過秒クロック(active の間だけ進み、key が変わるとリセット) */
const usePhaseClock = (active: boolean, key: string, paused: boolean) => {
  const [t, setT] = useState(0);
  const st = useRef({ key: '', elapsed: 0 });
  useEffect(() => {
    if (!active || paused) return;
    if (st.current.key !== key) {
      st.current = { key, elapsed: 0 };
      setT(0);
    }
    const t0 = performance.now();
    const base = st.current.elapsed;
    let raf = 0;
    const tick = () => {
      st.current.elapsed = base + (performance.now() - t0) / 1000;
      setT(st.current.elapsed);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, paused, key]);
  return active && st.current.key === key ? t : 0;
};

const SPARKLES = Array.from({ length: 16 }, (_, i) => ({ x: 6 + ((i * 37) % 88), y: 6 + ((i * 53) % 80), d: (i % 7) * 0.23, s: 16 + ((i * 11) % 22) }));

const shuffle = <T,>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// 選んだセットの固定の問題を順番どおりに出し、左右の並びだけシャッフルする
const pickQuestions = (set: number): Question[] =>
  questionSets[set].questionIds
    .map((id) => (allQuestions as RawQuestion[]).find((q) => q.id === id)!)
    .map((q) => {
      const order = shuffle([0, 1]);
      return { id: q.id, question: q.question, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer) };
    });

const assetUrl = (p: string) => `${import.meta.env.BASE_URL}${p.replace(/^\//, '')}`;

function Card({ choice, side, state, disabled, onPick, slide }: { choice: Choice; side: 'left' | 'right'; state: 'idle' | 'picked' | 'correct' | 'wrong' | 'dim'; disabled: boolean; onPick: () => void; slide: { x: number; o: number } }) {
  return (
    <div className="card-slot" style={{ transform: `translateX(${slide.x}vw)`, opacity: slide.o }}>
      <button type="button" className={`card card-${side} ${state}`} disabled={disabled} onClick={onPick} aria-label={`${side === 'left' ? '左' : '右'}：${choice.label}`}>
        <span className="card-art">
          {choice.image ? <img src={assetUrl(choice.image)} alt="" draggable={false} /> : choice.big ? <span className="card-big">{choice.big}</span> : <span className="card-emoji">{choice.emoji ?? '❓'}</span>}
        </span>
        <span className="card-label">{choice.label}</span>
        <span className="card-key">{side === 'left' ? '←' : '→'}</span>
      </button>
    </div>
  );
}

function App() {
  const previewParams = import.meta.env.DEV ? new URLSearchParams(window.location.search) : null;
  const preview = previewParams?.get('preview') === '1';
  const previewStage = Math.max(1, Math.min(5, Number(previewParams?.get('stage')) || 1));
  const [phase, setPhase] = useState<Phase>('title');
  const [setNo, setSetNo] = useState(0); // 選択中の問題セット
  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [remaining, setRemaining] = useState(TIME_LIMIT);

  const [use3d, setUse3d] = useState(hasWebGL);
  const fail3d = useCallback(() => setUse3d(false), []);
  const caveControl = useRef<CaveControl>({ mode: 'stop', suspense: false, paused: false, event: 'none', scenery: 0 });
  const [muted, setMuted] = useState(false);
  const [impacted, setImpacted] = useState(false); // 溶岩に突入したか
  const lastRescue = useRef(false);
  const lastBeep = useRef<number | null>(null); // 同じ秒に二重に鳴らさない
  const omenRef = useRef(0.7);
  const [revealed, setRevealed] = useState(false); // 結果(正誤)を見せてよい段階か
  const [rescued, setRescued] = useState(false);
  const [cleared, setCleared] = useState(false); // 財宝部屋に到着し CLEARED を出したか
  const [paused, setPaused] = useState(false);
  const [run, setRun] = useState(0); // リトライ/タイトル復帰ごとに増やすタイマー識別子
  useEffect(() => {
    bgm.muted = muted;
    allSfx.forEach((a) => (a.muted = muted));
    beepMuted = muted;
  }, [muted]);

  const q = questions[index];
  const correct = picked !== null && q && picked === q.answer;

  const start = useCallback((set: number = setNo) => {
    setSetNo(set);
    restartBgm();
    stopAllSfx();
    setImpacted(false);
    setCleared(false);
    setRescued(false);
    lastRescue.current = false;
    setRun((r) => r + 1);
    setPaused(false);
    initCountdownAudio(); // 開始操作内で AudioContext を作成して resume
    lastBeep.current = null;
    unlockSfx(); // クリック/タップ/キー操作の中で再生(自動再生制限対策)
    const set5 = pickQuestions(set);
    setQuestions(set5);
    const preview = import.meta.env.DEV && run === 0 ? Number(new URLSearchParams(window.location.search).get('stage')) : 1;
    setIndex(Number.isInteger(preview) && preview >= 1 && preview <= set5.length ? preview - 1 : 0);
    setPicked(null);
    setTimedOut(false);
    setRemaining(TIME_LIMIT);
    setPhase('intro');
  }, [run, setNo]);

  const answer = useCallback(
    (choice: number | null) => {
      if (phase !== 'question' || !q || paused) return;
      setPicked(choice);
      setTimedOut(choice === null);
      setRevealed(false);
      omenRef.current = 0.5 + Math.random() * 0.5;
      if (choice !== null) {
        setPhase('suspense'); // 溜めてから結果発表
        return;
      }
      setPhase('fall');
    },
    [phase, q, paused],
  );

  // 溜め明けに結果を発表(フェイントは4問目の正解時のみ)
  usePausableTimeout(phase === 'suspense' && !!q, `s-${run}-${index}`, SUSPENSE_MS, paused, () => {
    const ok = picked === q.answer;
    // 結果は溜めの時点で決まっているが、表示・音は演出の最後まで出さない(全問が崖の予兆→落下に入る)。
    // 不正解=溶岩に突入 / 正解=下から線路がせり上がって助かる(25%) か 橋が組み上がって渡る
    const rescue = ok && use3d && RESCUE_QUERY !== '0' && (RESCUE_QUERY === '1' || Math.random() < (lastRescue.current ? RESCUE_P_AFTER : RESCUE_P));
    if (ok) lastRescue.current = rescue;
    omenRef.current = 0.5 + Math.random() * 0.5;
    setPhase(!ok ? 'fall' : rescue ? 'rescue' : 'feint');
  });

  // 制限時間(一時停止中は経過を保持)
  const qTimer = useRef({ key: '', elapsed: 0 });
  useEffect(() => {
    if (phase !== 'question' || paused) return;
    const key = `q-${run}-${index}`;
    if (qTimer.current.key !== key) {
      qTimer.current = { key, elapsed: 0 };
      lastBeep.current = null;
      setRemaining(TIME_LIMIT);
    }
    const t0 = performance.now();
    const base = qTimer.current.elapsed;
    let raf = 0;
    const tick = () => {
      const used = base + performance.now() - t0;
      qTimer.current.elapsed = used;
      const left = Math.max(0, TIME_LIMIT - used);
      setRemaining(Math.ceil(left / 1000) * 1000); // 表示は秒単位なので秒が変わるときだけ再描画(毎フレームの再レンダリングで3D描画が詰まるのを防ぐ)
      const sec = Math.ceil(left / 1000);
      if (sec > 0 && sec <= 10 && lastBeep.current !== sec) {
        lastBeep.current = sec;
        beep(sec);
      }
      if (left <= 0) answer(null);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, index, run, paused, answer]);

  // 演出フェーズの遷移
  usePausableTimeout(phase === 'forward' || (phase === 'feint' && !use3d), `${phase}-${run}-${index}`, phase === 'feint' ? PHASE_MS.feint : PHASE_MS.forward, paused, () => {
    if (phase === 'feint') {
      setPhase('forward'); // フェイント後に前進
      return;
    }
    if (index + 1 >= questions.length) setPhase('clear');
    else {
      setIndex(index + 1);
      setPicked(null);
      setTimedOut(false);
      setPhase('intro');
    }
  });
  const fallKey = `fall-${run}-${index}`;
  const onCue = useCallback((cue: 'fall' | 'impact' | 'arrive' | 'rescued' | 'rescueEnd') => {
    onCave3dCue(cue);
    if (cue === 'rescued') {
      setRescued(true);
      setRevealed(true);
    }
    if (cue === 'rescueEnd') setPhase((p) => (p === 'rescue' || p === 'feint' ? 'forward' : p)); // 助かったら走り続けて次へ
    if (cue === 'impact') {
      setImpacted(true);
      setRevealed(true);
    }
    if (cue === 'arrive') setCleared(true);
  }, []);
  // 3D: 溶岩突入の合図の少し後に GAME OVER。合図が来ない場合の保険は長めのタイマー
  usePausableTimeout(phase === 'fall' && use3d && impacted, `${fallKey}-imp`, 600, paused, () => setPhase('gameover'));
  usePausableTimeout(phase === 'fall' && use3d, `${fallKey}-max`, 25000, paused, () => setPhase('gameover'));
  // CSS 背景(WebGL非対応)の場合は時間で擬似的に落下音→着水音→GAME OVER
  usePausableTimeout(phase === 'fall' && !use3d, `${fallKey}-c1`, 1800, paused, () => onCave3dCue('fall'));
  usePausableTimeout(phase === 'fall' && !use3d, `${fallKey}-c2`, 3000, paused, () => onCave3dCue('impact'));
  usePausableTimeout(phase === 'fall' && !use3d, fallKey, 3700, paused, () => setPhase('gameover'));
  usePausableTimeout(phase === 'rescue' || (phase === 'feint' && use3d), `rescue-${run}-${index}-${phase}`, 25000, paused, () => setPhase('forward')); // 保険
  usePausableTimeout(phase === 'feint' && !use3d, `feint-r-${run}-${index}`, 1600, paused, () => onCue('rescued')); // CSS 背景では時間で結果確定
  usePausableTimeout(phase === 'clear' && !use3d, `clear-${run}`, 1500, paused, () => onCue('arrive')); // CSS 背景では時間で CLEARED

  const introT = usePhaseClock(phase === 'intro', `i-${run}-${index}`, paused);
  const fwdT = usePhaseClock(phase === 'forward', `f-${run}-${index}`, paused);
  const layout = introLayout(q ? q.question.length : 0);
  const introTotal = reduceMotion ? 0.3 : layout.total;
  useEffect(() => {
    if (phase === 'intro' && introT >= introTotal) setPhase('question'); // 提示が終わってからタイマー開始
  }, [phase, introT, introTotal]);

  const canPause = (phase === 'clear' && !cleared) || phase === 'intro' || phase === 'question' || phase === 'suspense' || phase === 'forward' || phase === 'feint' || phase === 'rescue' || phase === 'fall';
  const pause = useCallback(() => {
    setPaused(true);
    bgm.pause();
    pauseSfx();
  }, []);
  const resume = useCallback(() => {
    setPaused(false);
    startBgm();
    resumeSfx();
  }, []);
  const toTitle = useCallback(() => {
    setPaused(false);
    bgm.pause();
    bgm.currentTime = 0;
    stopAllSfx();
    lastBeep.current = null;
    resumeSfxList = [];
    setCleared(false);
    setRescued(false);
    setPhase('title');
  }, []);

  // GAME OVER の表示と同時にゲームオーバー音(着水音のあと)
  useEffect(() => {
    if (phase === 'gameover') {
      playAudio(sfxGameOver);
      fadeOutBgm(); // GAME OVER が出る瞬間にBGMを止めてゲームオーバー音を聞かせる
    }
  }, [phase]);
  useEffect(() => {
    if (cleared) fadeOutBgm(); // CLEARED が出る瞬間にBGMを止める
  }, [cleared]);

  // キーボード
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (preview || e.repeat) return;
      if (canPause && (e.key === 'Escape' || e.key === 'p' || e.key === 'P')) {
        if (paused) resume();
        else pause();
        return;
      }
      if (paused) return;
      if (phase === 'question') {
        if (e.key === 'ArrowLeft') answer(0);
        else if (e.key === 'ArrowRight') answer(1);
      } else if ((phase === 'gameover' || (phase === 'clear' && cleared)) && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, answer, start, canPause, paused, pause, resume, cleared, preview]);

  const playing = phase !== 'title' && !!q;
  const judged = phase === 'forward' || phase === 'feint' || phase === 'rescue' || phase === 'fall' || phase === 'gameover';
  const cardState = (i: number): 'idle' | 'picked' | 'correct' | 'wrong' | 'dim' => {
    // 演出の最後(revealed)まで正誤が分かる見た目は出さない
    if (phase === 'suspense' || ((phase === 'feint' || phase === 'rescue' || phase === 'fall') && !revealed)) return picked === i ? 'picked' : 'dim';
    if (!judged || !q) return 'idle';
    if (i === q.answer) return phase === 'fall' ? 'correct' : 'correct';
    return picked === i ? 'wrong' : 'dim';
  };
  caveControl.current = {
    mode: preview ? 'run' : phase === 'forward' ? 'fast' : phase === 'intro' || phase === 'question' || phase === 'suspense' ? 'run' : 'stop',
    scenery: preview ? previewStage - 1 : index,
    suspense: phase === 'suspense',
    paused,
    omen: omenRef.current,
    event: phase === 'fall' || phase === 'gameover' ? 'fall' : phase === 'feint' ? 'feint' : phase === 'rescue' ? 'rescue' : phase === 'clear' ? 'clear' : 'none',
  };
  // 看板・カード・問題番号の姿勢(intro: 登場 / forward: 退場 / それ以外: 静止)
  const exitU = phase === 'forward' && !reduceMotion ? Math.min(1, Math.max(0, (fwdT - FWD_GLOW_S) / 0.7)) : 0;
  const exitE = exitU * exitU * exitU;
  let signY = phase === 'clear' ? -420 : -exitE * 420;
  let signRot = 0;
  let typed = q ? q.question.length : 0;
  let badge = 1;
  const slideOf = (side: number): { x: number; o: number } => {
    if (phase === 'intro' && !reduceMotion) {
      const tc = introT - layout.cardStart - (side > 0 ? CARD_GAP_S : 0);
      if (tc <= 0) return { x: side * 80, o: 0 };
      return { x: side * 80 * (1 - spring(tc * 1.25)), o: Math.min(1, tc * 8) };
    }
    return { x: side * 115 * exitE, o: 1 - 0.4 * exitU };
  };
  if (phase === 'intro' && !reduceMotion) {
    const p = spring(introT * 1.6);
    signY = (1 - p) * -360;
    const ts = introT - 0.25;
    signRot = ts > 0 ? 3.2 * Math.exp(-2.4 * ts) * Math.sin(10 * ts) : 0;
    typed = Math.max(0, Math.min(q.question.length, Math.floor((introT - SIGN_DROP_S) / typeSpeed(q.question.length))));
    badge = Math.max(0, spring((introT - 0.1) * 1.7));
  }
  const running = phase === 'question' || phase === 'suspense';
  const secLabel = running ? Math.ceil(remaining / 1000) : phase === 'intro' ? TIME_LIMIT_SEC : '-';
  const urgent = running && Math.ceil(remaining / 1000) <= 5; // 残り5秒以下で赤+脈動
  const abyss = !use3d && (phase === 'fall' || phase === 'feint');

  if (preview) return <div className="stage">{use3d && <Cave3D control={caveControl} onFail={fail3d} onCue={onCue} />}</div>;

  return (
    <div className={`stage ${paused ? 'paused' : ''} ${phase === 'forward' ? 'fast' : phase === 'intro' || phase === 'question' || phase === 'suspense' ? 'run' : ''} ${phase === 'feint' || phase === 'rescue' || phase === 'fall' || phase === 'suspense' ? 'tense' : ''}`}>
      {use3d ? (
        <Cave3D control={caveControl} onFail={fail3d} onCue={onCue} />
      ) : (
        <div className="cave" aria-hidden>
          <div className="tunnel" />
          <div className="wall wall-left" />
          <div className="wall wall-right" />
          <div className="rails" />
          <div className="torch torch-l"><i>🔥</i></div>
          <div className="torch torch-r"><i>🔥</i></div>
        </div>
      )}
      <div className={`abyss ${abyss ? 'show' : ''}`} aria-hidden />

      <button type="button" className="mute" onClick={() => setMuted((m) => !m)} aria-label={muted ? 'BGMをオンにする' : 'BGMをミュートする'} aria-pressed={muted}>
        {muted ? '🔇' : '🔊'}
      </button>
      <div className="credit">BGM: 魔王魂</div>

      <header className="sign-wrap">
        <div className="chain" />
        <div className="sign" style={{ transform: `translateY(${signY}px) rotate(${signRot}deg)` }}>
          <i className="chain-v chain-v-l" />
          <i className="chain-v chain-v-r" />
          <h1 aria-label={playing ? q.question : undefined}>
            {playing ? (
              <>
                <span>{q.question.slice(0, typed)}</span>
                <span className="ghost">{q.question.slice(typed)}</span>
              </>
            ) : (
              'トロッコアドベンチャー'
            )}
          </h1>
        </div>
        <div className="chain" />
      </header>

      {phase === 'clear' && !cleared && (
        <button type="button" className="pause pause-fixed" onClick={pause} aria-label="一時停止">⏸</button>
      )}
      {playing && phase !== 'clear' && (
        <div className="hud">
          <span className="hud-step" style={{ transform: `scale(${badge})`, opacity: Math.min(1, badge * 2) }}>第 {index + 1} 問 / 全{questions.length}問</span>
          {canPause && (
            <button type="button" className="pause" onClick={pause} aria-label="一時停止">⏸</button>
          )}
        </div>
      )}

      <main className="board">
        {playing && phase !== 'clear' && (
          <div className="cards">
            {q.choices.map((c, i) => (
              <Card key={i} choice={c} side={i === 0 ? 'left' : 'right'} state={cardState(i)} disabled={phase !== 'question' || paused} onPick={() => answer(i)} slide={slideOf(i === 0 ? -1 : 1)} />
            ))}
          </div>
        )}
        {(phase === 'intro' || phase === 'question') && (
          <div className={`timer ${urgent ? 'urgent' : ''} ${running ? '' : 'idle'}`} role="timer" aria-label="残り時間">
            <span key={secLabel} className="timer-num">{secLabel}</span>
          </div>
        )}
        <AnimatePresence>
          {(phase === 'suspense' || ((phase === 'feint' || phase === 'rescue' || phase === 'fall') && !revealed)) && (
            <motion.div className="callout suspense" key="sus" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              どっちだ…！？
            </motion.div>
          )}
          {revealed && phase === 'rescue' && (
            <motion.div key="saved" className="callout ok" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              助かった！
            </motion.div>
          )}
          {revealed && phase === 'feint' && (
            <motion.div key="bridge" className="callout ok" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              正解！
            </motion.div>
          )}
          {phase === 'forward' && correct && (
            <motion.div className="callout ok" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              正解！
            </motion.div>
          )}
          {phase === 'fall' && revealed && (
            <motion.div className="callout ng" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              {timedOut ? '時間切れ！' : '不正解！'}
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {paused && (
        <div className="overlay pause-overlay" role="dialog" aria-label="一時停止">
          <div className="panel">
            <h2 className="win">一時停止中</h2>
            <button className="btn" onClick={resume} autoFocus>再開</button>
            <button className="btn sub" onClick={toTitle}>タイトルに戻る</button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {phase === 'title' && (
          <motion.div className="overlay" key="title" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="panel">
              <p className="panel-lead">制限時間は1問{TIME_LIMIT_SEC}秒</p>
              <p>正しいと思う方を選んで、トロッコを進めよう。<br />間違えると…奈落へまっさかさま！</p>
              <p className="panel-keys">PC：← / → キーまたはクリック　スマホ：タップ</p>
              <p className="panel-lead">問題セットを選んでスタート</p>
              <div className="set-list">
                {questionSets.map((set, i) => (
                  <button key={set.id} className="btn set-btn" onClick={() => start(i)} autoFocus={i === 0}>
                    <span aria-hidden>{set.emoji}</span> {set.title}（{set.questionIds.length}問）
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}
        {phase === 'gameover' && (
          <motion.div className="overlay dark gameover" key="over" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
            <motion.div
              className="go-title"
              initial={{ scale: 3.4, opacity: 0 }}
              animate={{ scale: [3.4, 0.9, 1.04, 1], opacity: [0, 1, 1, 1] }}
              transition={{ duration: reduceMotion ? 0.01 : 0.7, times: [0, 0.45, 0.75, 1], ease: 'easeOut' }}
            >
              GAME OVER
            </motion.div>
            <motion.div className="go-menu" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: reduceMotion ? 0 : 0.7, duration: 0.4 }}>
              <p>{index + 1}問目で奈落へ転落…（{index}問クリア）</p>
              {q && <p className="panel-ans">正解：{q.choices[q.answer].label}</p>}
              <div className="go-btns">
                <button className="btn" onClick={() => start()} autoFocus>リトライ</button>
                <button className="btn sub" onClick={toTitle}>タイトルへ</button>
              </div>
            </motion.div>
          </motion.div>
        )}
        {phase === 'clear' && cleared && (
          <motion.div className="overlay clear" key="clear" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }}>
            <div className="rays" aria-hidden />
            <div className="speedlines" aria-hidden />
            <motion.div className="flash-white" aria-hidden initial={{ opacity: 0.95 }} animate={{ opacity: 0 }} transition={{ duration: 0.6 }} />
            {SPARKLES.map((sp, i) => (
              <i key={i} className="twinkle" style={{ left: `${sp.x}%`, top: `${sp.y}%`, animationDelay: `${sp.d}s`, fontSize: `${sp.s}px` }} aria-hidden>✦</i>
            ))}
            <motion.div
              className="cleared"
              role="heading"
              aria-label="CLEARED"
              initial={{ scale: 0.1, opacity: 0, rotate: -6 }}
              animate={{ scale: [0.1, 1.28, 0.94, 1.04, 1], opacity: 1, rotate: [-6, 2, -1, 0, 0] }}
              transition={{ duration: reduceMotion ? 0.01 : 0.9, times: [0, 0.4, 0.62, 0.82, 1], ease: 'easeOut' }}
            >
              <span className="cl-back" aria-hidden>CLEARED</span>
              <span className="cl-front" aria-hidden>CLEARED</span>
              <span className="cl-shine" aria-hidden>CLEARED</span>
            </motion.div>
            <motion.div className="clear-menu" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: reduceMotion ? 0 : 0.9, duration: 0.4 }}>
              <p>全{questions.length}問正解！ 財宝を手に入れた！</p>
              <div className="go-btns">
                <button className="btn" onClick={() => start()} autoFocus>もう一度あそぶ</button>
                <button className="btn sub" onClick={toTitle}>タイトルへ</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
