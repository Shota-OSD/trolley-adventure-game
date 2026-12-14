import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { motion, AnimatePresence, useAnimate } from 'motion/react';
import allQuestions from './data/questions.json';
import { Cave3D, hasWebGL, type CaveControl } from './Cave3D';
import './style.css';

type Choice = { label: string; emoji?: string; image?: string };
type RawQuestion = { id: number; genre: string; question: string; choices: Choice[]; answer: number };
type Question = { id: number; question: string; choices: Choice[]; answer: number };
type Phase = 'title' | 'question' | 'suspense' | 'forward' | 'feint' | 'fall' | 'gameover' | 'clear';

const TOTAL = 5;
const TIME_LIMIT_SEC = 15; // 1問の制限時間(秒)
const TIME_LIMIT = TIME_LIMIT_SEC * 1000;
const FEINT_INDEX = 3; // 4問目
const SUSPENSE_MS = 5000; // 選択後の溜め
const PHASE_MS = { forward: 1300, feint: 3000, fall: 2400 };

// BGM は1つのインスタンスを使い回す(リトライしても二重再生しない)
const bgm = new Audio(`${import.meta.env.BASE_URL}maou_bgm_fantasy12.mp3`);
bgm.loop = true;
bgm.volume = 0.4;
const startBgm = () => {
  if (bgm.paused) void bgm.play().catch(() => {});
};

// 効果音(結果発表時に再生)。iOS 対策で開始操作内に無音で一度再生して解錠する
const sfxCorrect = new Audio(`${import.meta.env.BASE_URL}correct.mp3`);
const sfxIncorrect = new Audio(`${import.meta.env.BASE_URL}incorrect.mp3`);
const unlockSfx = () =>
  [sfxCorrect, sfxIncorrect].forEach((a) => {
    a.volume = 0;
    void a.play().then(() => {
      a.pause();
      a.currentTime = 0;
      a.volume = 1;
    }).catch(() => {
      a.volume = 1;
    });
  });
const playSfx = (ok: boolean) => {
  const a = ok ? sfxCorrect : sfxIncorrect;
  a.currentTime = 0;
  void a.play().catch(() => {});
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

const shuffle = <T,>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// ランダムに5問選び、左右の並びもシャッフルする
const pickQuestions = (): Question[] =>
  shuffle(allQuestions as RawQuestion[])
    .slice(0, TOTAL)
    .map((q) => {
      const order = shuffle([0, 1]);
      return { id: q.id, question: q.question, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer) };
    });

const assetUrl = (p: string) => `${import.meta.env.BASE_URL}${p.replace(/^\//, '')}`;

function Trolley({ phase, paused }: { phase: Phase; paused: boolean }) {
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const ctl = useRef<ReturnType<typeof animate> | null>(null);
  useEffect(() => {
    const keyframes =
      phase === 'suspense'
        ? { y: ['0%', '-4%', '0%', '-4%', '0%'], x: ['0%', '-3%', '3%', '-3%', '0%'], rotate: [-3, 3, -3, 3, -3], scale: 1, opacity: 1 }
        : phase === 'fall'
          ? { y: ['0%', '-95%', '-95%', '420%'], x: ['0%', '0%', '6%', '20%'], scale: [1, 0.62, 0.62, 0.4], rotate: [0, 0, 8, 75], opacity: [1, 1, 1, 0] }
          : phase === 'feint'
            ? { y: ['0%', '-95%', '-95%', '-95%', '-95%', '-95%', '0%'], scale: [1, 0.62, 0.62, 0.62, 0.62, 0.62, 1], rotate: [0, 0, 22, -6, 28, 0, 0], x: '0%', opacity: 1 }
            : phase === 'forward'
              ? { y: ['0%', '-4%', '0%', '-4%', '0%'], x: '0%', scale: 1, rotate: 0, opacity: 1 }
              : { y: '0%', x: '0%', scale: 1, rotate: 0, opacity: 1 };
    const duration = phase === 'suspense' ? 0.35 : phase === 'fall' ? 2.2 : phase === 'feint' ? 2.8 : phase === 'forward' ? 0.9 : 0.3;
    const times = phase === 'fall' ? [0, 0.35, 0.6, 1] : phase === 'feint' ? [0, 0.2, 0.35, 0.5, 0.65, 0.78, 1] : undefined;
    ctl.current = animate(scope.current, keyframes, { duration, times, repeat: phase === 'suspense' ? Infinity : 0, ease: phase === 'fall' ? 'easeIn' : 'easeInOut' });
    return () => ctl.current?.stop();
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (paused) ctl.current?.pause();
    else ctl.current?.play();
  }, [paused]);
  return (
    <div className="trolley" ref={scope}>
      <svg viewBox="0 -14 200 144" aria-hidden>
        <ellipse cx="100" cy="122" rx="78" ry="7" fill="rgba(0,0,0,.45)" />
        <path d="M18 34 L182 34 L166 98 L34 98 Z" fill="#8a5a2b" stroke="#2d1a0a" strokeWidth="5" strokeLinejoin="round" />
        <path d="M24 52 L176 52 L172 66 L28 66 Z" fill="#6d4420" />
        <rect x="14" y="26" width="172" height="14" rx="5" fill="#b8b8c0" stroke="#2d1a0a" strokeWidth="4" />
        <circle cx="58" cy="108" r="14" fill="#444" stroke="#111" strokeWidth="4" />
        <circle cx="142" cy="108" r="14" fill="#444" stroke="#111" strokeWidth="4" />
        <circle cx="58" cy="108" r="4" fill="#ccc" />
        <circle cx="142" cy="108" r="4" fill="#ccc" />
        <g>
          <circle cx="100" cy="18" r="24" fill="#f6c28b" stroke="#2d1a0a" strokeWidth="4" />
          <path d="M74 14 Q100 -14 126 14 Z" fill="#f5c400" stroke="#2d1a0a" strokeWidth="4" strokeLinejoin="round" />
          <circle cx="91" cy="22" r="3.5" fill="#222" />
          <circle cx="109" cy="22" r="3.5" fill="#222" />
          <path d="M92 31 Q100 37 108 31" stroke="#222" strokeWidth="3" fill="none" strokeLinecap="round" />
        </g>
        <path d="M18 34 L182 34 L170 80 L30 80 Z" fill="none" />
      </svg>
    </div>
  );
}

function Card({ choice, side, state, disabled, onPick }: { choice: Choice; side: 'left' | 'right'; state: 'idle' | 'picked' | 'correct' | 'wrong' | 'dim'; disabled: boolean; onPick: () => void }) {
  return (
    <motion.button
      type="button"
      className={`card card-${side} ${state}`}
      disabled={disabled}
      onClick={onPick}
      aria-label={`${side === 'left' ? '左' : '右'}：${choice.label}`}
      initial={{ opacity: 0, y: 40, scale: 0.9 }}
      animate={state === 'wrong' ? { x: [0, -12, 12, -8, 8, 0], opacity: 1, y: 0, scale: 1 } : { opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: state === 'wrong' ? 0.4 : 0.35 }}
      whileTap={disabled ? undefined : { scale: 0.96 }}
    >
      <span className="card-art">
        {choice.image ? <img src={assetUrl(choice.image)} alt="" draggable={false} /> : <span className="card-emoji">{choice.emoji ?? '❓'}</span>}
      </span>
      <span className="card-label">{choice.label}</span>
      <span className="card-key">{side === 'left' ? '←' : '→'}</span>
    </motion.button>
  );
}

function App() {
  const [phase, setPhase] = useState<Phase>('title');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [remaining, setRemaining] = useState(TIME_LIMIT);

  const [use3d, setUse3d] = useState(hasWebGL);
  const fail3d = useCallback(() => setUse3d(false), []);
  const caveControl = useRef<CaveControl>({ mode: 'stop', suspense: false, paused: false });
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [run, setRun] = useState(0); // リトライ/タイトル復帰ごとに増やすタイマー識別子
  useEffect(() => {
    bgm.muted = muted;
  }, [muted]);

  const q = questions[index];
  const correct = picked !== null && q && picked === q.answer;

  const start = useCallback(() => {
    startBgm();
    setRun((r) => r + 1);
    setPaused(false);
    unlockSfx(); // クリック/タップ/キー操作の中で再生(自動再生制限対策)
    setQuestions(pickQuestions());
    setIndex(0);
    setPicked(null);
    setTimedOut(false);
    setRemaining(TIME_LIMIT);
    setPhase('question');
  }, []);

  const answer = useCallback(
    (choice: number | null) => {
      if (phase !== 'question' || !q || paused) return;
      setPicked(choice);
      setTimedOut(choice === null);
      if (choice !== null) {
        setPhase('suspense'); // 溜めてから結果発表
        return;
      }
      playSfx(false);
      setPhase('fall');
    },
    [phase, q, paused],
  );

  // 溜め明けに結果を発表(フェイントは4問目の正解時のみ)
  usePausableTimeout(phase === 'suspense' && !!q, `s-${run}-${index}`, SUSPENSE_MS, paused, () => {
    const ok = picked === q.answer;
    playSfx(ok);
    setPhase(ok ? (index === FEINT_INDEX ? 'feint' : 'forward') : 'fall');
  });

  // 制限時間(一時停止中は経過を保持)
  const qTimer = useRef({ key: '', elapsed: 0 });
  useEffect(() => {
    if (phase !== 'question' || paused) return;
    const key = `q-${run}-${index}`;
    if (qTimer.current.key !== key) {
      qTimer.current = { key, elapsed: 0 };
      setRemaining(TIME_LIMIT);
    }
    const t0 = performance.now();
    const base = qTimer.current.elapsed;
    let raf = 0;
    const tick = () => {
      const used = base + performance.now() - t0;
      qTimer.current.elapsed = used;
      const left = Math.max(0, TIME_LIMIT - used);
      setRemaining(left);
      if (left <= 0) answer(null);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, index, run, paused, answer]);

  // 演出フェーズの遷移
  usePausableTimeout(phase === 'forward' || phase === 'feint', `${phase}-${run}-${index}`, phase === 'feint' ? PHASE_MS.feint : PHASE_MS.forward, paused, () => {
    if (phase === 'feint') {
      setPhase('forward'); // フェイント後に前進
      return;
    }
    if (index + 1 >= TOTAL) setPhase('clear');
    else {
      setIndex(index + 1);
      setPicked(null);
      setTimedOut(false);
      setPhase('question');
    }
  });
  usePausableTimeout(phase === 'fall', `fall-${run}-${index}`, PHASE_MS.fall, paused, () => setPhase('gameover'));

  const canPause = phase === 'question' || phase === 'suspense' || phase === 'forward' || phase === 'feint' || phase === 'fall';
  const pause = useCallback(() => {
    setPaused(true);
    bgm.pause();
  }, []);
  const resume = useCallback(() => {
    setPaused(false);
    startBgm();
  }, []);
  const toTitle = useCallback(() => {
    setPaused(false);
    bgm.pause();
    bgm.currentTime = 0;
    setPhase('title');
  }, []);

  // キーボード
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (canPause && (e.key === 'Escape' || e.key === 'p' || e.key === 'P')) {
        if (paused) resume();
        else pause();
        return;
      }
      if (paused) return;
      if (phase === 'question') {
        if (e.key === 'ArrowLeft') answer(0);
        else if (e.key === 'ArrowRight') answer(1);
      } else if ((phase === 'title' || phase === 'gameover' || phase === 'clear') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, answer, start, canPause, paused, pause, resume]);

  const playing = phase !== 'title' && !!q;
  const judged = phase === 'forward' || phase === 'feint' || phase === 'fall';
  const cardState = (i: number): 'idle' | 'picked' | 'correct' | 'wrong' | 'dim' => {
    if (phase === 'suspense') return picked === i ? 'picked' : 'dim';
    if (!judged || !q) return 'idle';
    if (i === q.answer) return phase === 'fall' ? 'correct' : 'correct';
    return picked === i ? 'wrong' : 'dim';
  };
  caveControl.current = {
    mode: phase === 'forward' ? 'fast' : phase === 'question' || phase === 'suspense' ? 'run' : 'stop',
    suspense: phase === 'suspense',
    paused,
  };
  const urgent = remaining < 3000;
  const abyss = phase === 'fall' || phase === 'feint';

  return (
    <div className={`stage ${paused ? 'paused' : ''} ${phase === 'forward' ? 'fast' : phase === 'question' || phase === 'suspense' ? 'run' : ''} ${phase === 'feint' || phase === 'suspense' ? 'tense' : ''} ${phase === 'fall' ? 'falling' : ''}`}>
      {use3d ? (
        <Cave3D control={caveControl} onFail={fail3d} />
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
        <div className="sign">
          <AnimatePresence mode="wait">
            <motion.h1 key={playing ? q.id : 'title'} initial={{ opacity: 0, y: -14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
              {playing ? q.question : 'トロッコアドベンチャー'}
            </motion.h1>
          </AnimatePresence>
        </div>
        <div className="chain" />
      </header>

      {playing && (
        <div className="hud">
          <span className="hud-step">第 {index + 1} 問 / {TOTAL}</span>
          <div className={`timer ${urgent ? 'urgent' : ''}`} role="timer" aria-label="残り時間">
            <div className="timer-bar" style={{ transform: `scaleX(${phase === 'question' || phase === 'suspense' ? remaining / TIME_LIMIT : judged ? 0 : 1})` }} />
            <span className="timer-num">{phase === 'question' || phase === 'suspense' ? Math.ceil(remaining / 1000) : '-'}</span>
          </div>
          {canPause && (
            <button type="button" className="pause" onClick={pause} aria-label="一時停止">⏸</button>
          )}
        </div>
      )}

      <main className="board">
        {playing && (
          <div className="cards" key={q.id}>
            {q.choices.map((c, i) => (
              <Card key={i} choice={c} side={i === 0 ? 'left' : 'right'} state={cardState(i)} disabled={phase !== 'question' || paused} onPick={() => answer(i)} />
            ))}
          </div>
        )}
        <Trolley phase={phase} paused={paused} />
        <AnimatePresence>
          {phase === 'suspense' && (
            <motion.div className="callout suspense" key="sus" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              どっちだ…！？
            </motion.div>
          )}
          {phase === 'feint' && (
            <motion.div className="callout" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              あぶない…！
            </motion.div>
          )}
          {phase === 'forward' && correct && (
            <motion.div className="callout ok" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
              正解！
            </motion.div>
          )}
          {phase === 'fall' && (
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
              <p className="panel-lead">全{TOTAL}問・制限時間は1問{TIME_LIMIT_SEC}秒</p>
              <p>正しいと思う方を選んで、トロッコを進めよう。<br />間違えると…奈落へまっさかさま！</p>
              <p className="panel-keys">PC：← / → キーまたはクリック　スマホ：タップ</p>
              <button className="btn" onClick={start} autoFocus>スタート</button>
            </div>
          </motion.div>
        )}
        {phase === 'gameover' && (
          <motion.div className="overlay dark" key="over" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="panel">
              <h2 className="over">ゲームオーバー</h2>
              <p>{index + 1}問目で奈落へ転落…（{index}問クリア）</p>
              {q && <p className="panel-ans">正解：{q.choices[q.answer].label}</p>}
              <button className="btn" onClick={start} autoFocus>リトライ</button>
            </div>
          </motion.div>
        )}
        {phase === 'clear' && (
          <motion.div className="overlay clear" key="clear" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="panel">
              <h2 className="win">🎉 ゴール！ 全問正解！ 🎉</h2>
              <p>見事、5問すべてに正解してトロッコは出口へ到着しました。</p>
              <button className="btn" onClick={start} autoFocus>もう一度あそぶ</button>
            </div>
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
