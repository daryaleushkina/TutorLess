import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { dictionaries } from '../i18n/dict';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { Cross, RichText } from '../training/QuestionContent';
import training from '../training/Training.module.css';
import { DiagramArt } from './Diagram';
import type { DiagramView } from './diagramContext';
import { clampZoom, FIT, fitBox, KEY_FACTOR, MIN_SCALE, panBy, pinch, toggleZoom, wheelFactor, zoomAt, type Point, type Stage, type Zoom } from './diagramZoom';
import styles from './Theory.module.css';

/** Сдвиг стрелками увеличенной схемы, пиксели сцены. */
const ARROW_STEP = 48;
/** Нажатие, а не перетаскивание: палец сдвинулся меньше, пиксели. */
const TAP_SLOP = 10;
/** Второе нажатие считается двойным, если пришло быстрее и ближе к первому. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DISTANCE = 30;

/**
 * Схема во весь экран (DESIGN.md, «Схема теории (R18)», решение Даши 07.12.2026): на телефоне и в мини-аппе — на весь
 * экран, на сайте — окно. Масштаб — щипком, колесом или щипком трекпада, двойным нажатием («вся схема» ↔ ×2,5) и
 * клавишами + − 0; увеличенную двигают пальцем, мышью или стрелками. Закрыть — Esc, «Назад» Telegram, нажатие мимо
 * окна или кнопка «Закрыть». Нативный dialog держит фокус внутри и закрывает статью от клавиатуры и диктора; рисуется
 * внутри экрана теории, чтобы цвета раздела дошли до схемы.
 */
export function DiagramViewer({ view, onClose }: { view: DiagramView; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const { shell } = useShell();
  const text = dictionaries[view.language].theory;
  const [zoom, setZoom] = useState<Zoom>(FIT);
  // Плавно — только шаги (клавиши, двойное нажатие); щипок, колесо и перетаскивание идут за рукой без задержки.
  const [smooth, setSmooth] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef({ start: { x: 0, y: 0 }, moved: false });
  const lastTap = useRef<{ time: number; point: Point } | null>(null);
  useBackButton(shell === 'telegram' ? onClose : null);

  // До удаления из документа: открытый модальный dialog, вынутый из страницы, оставил бы фокус ни на чём.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Фокус — на схему, а не на «Закрыть»: клавиши масштаба работают сразу, диктор начинает с описания схемы, крестик —
    // следующим по Tab, без рамки фокуса на нём при открытии мышью или пальцем.
    stage.current!.focus({ preventScroll: true });
    // Статья под окном не листается: на телефоне прокрутка иначе уходит под dialog.
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { element.close(); root.style.overflow = overflow; };
  }, []);

  /** Сцена сейчас: размер и прямоугольник рисунка в ней (поля svg — из его стиля). */
  const measure = (element: HTMLElement): Stage => {
    const art = element.querySelector('svg');
    const pad = art ? parseFloat(getComputedStyle(art).paddingLeft) || 0 : 0;
    const { clientWidth: width, clientHeight: height } = element;
    return { width, height, content: fitBox(width, height, view.diagram.width, view.diagram.height, pad) };
  };

  // Слушатели колеса и размера ставятся один раз — сцену они меряют свежей функцией.
  const measureRef = useRef(measure);
  useLayoutEffect(() => { measureRef.current = measure; });

  /** Пересчитать масштаб от сцены; step — шаг с плавным переходом. */
  const apply = (next: (zoom: Zoom, scene: Stage) => Zoom, step = false) => {
    const scene = measure(stage.current!);
    setSmooth(step);
    setZoom((zoom) => next(zoom, scene));
  };

  // Колесо — слушатель не пассивный: иначе браузер не даст отменить прокрутку и масштаб страницы щипком трекпада.
  useEffect(() => {
    const element = stage.current!;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const factor = wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      const scene = measureRef.current(element);
      setSmooth(false);
      setZoom((zoom) => zoomAt(zoom, factor, event.clientX - box.left, event.clientY - box.top, scene));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  // Сцена сменила размер (поворот телефона, окно браузера): сдвиг в пикселях прежней сцены мог увести увеличенную
  // схему за край — ограничиваем его заново.
  useEffect(() => {
    const element = stage.current!;
    // Сцена — та, что была при подписке: наблюдатель может сработать уже после закрытия окна, когда ссылка обнулена.
    const resized = new ResizeObserver(() => {
      if (!element.isConnected) return;
      const scene = measureRef.current(element);
      setSmooth(false);
      setZoom((zoom) => clampZoom(zoom, scene));
    });
    resized.observe(element);
    return () => resized.disconnect();
  }, []);

  const local = (event: PointerEvent): Point => {
    const box = stage.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = local(event);
    pointers.current.set(event.pointerId, point);
    // Второй палец — щипок, а не нажатие.
    gesture.current = pointers.current.size === 1 ? { start: point, moved: false } : { ...gesture.current, moved: true };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const map = pointers.current;
    const prev = map.get(event.pointerId);
    if (!prev) return;
    const next = local(event);
    map.set(event.pointerId, next);
    if (Math.hypot(next.x - gesture.current.start.x, next.y - gesture.current.start.y) > TAP_SLOP) gesture.current.moved = true;
    const other = [...map.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (other && map.size === 2) apply((zoom, scene) => pinch(zoom, prev, next, other, scene));
    else if (map.size === 1) apply((zoom, scene) => panBy(zoom, next.x - prev.x, next.y - prev.y, scene));
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const single = pointers.current.size === 1;
    pointers.current.delete(event.pointerId);
    if (!single || gesture.current.moved || event.type === 'pointercancel') return;
    const point = local(event);
    const previous = lastTap.current;
    if (previous && event.timeStamp - previous.time < DOUBLE_TAP_MS
      && Math.hypot(point.x - previous.point.x, point.y - previous.point.y) < DOUBLE_TAP_DISTANCE) {
      lastTap.current = null;
      apply((zoom, scene) => toggleZoom(zoom, point.x, point.y, scene), true);
    } else lastTap.current = { time: event.timeStamp, point };
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    const center = (zoom: Zoom, scene: Stage, factor: number) => zoomAt(zoom, factor, scene.width / 2, scene.height / 2, scene);
    const arrows: Record<string, [number, number]> = { ArrowLeft: [ARROW_STEP, 0], ArrowRight: [-ARROW_STEP, 0], ArrowUp: [0, ARROW_STEP], ArrowDown: [0, -ARROW_STEP] };
    if (event.key === '+' || event.key === '=') apply((zoom, scene) => center(zoom, scene, KEY_FACTOR), true);
    else if (event.key === '-' || event.key === '−' || event.key === '_') apply((zoom, scene) => center(zoom, scene, 1 / KEY_FACTOR), true);
    else if (event.key === '0') apply(() => FIT, true);
    else if (event.key in arrows && zoom.scale > MIN_SCALE) {
      const [dx, dy] = arrows[event.key]!;
      apply((current, scene) => panBy(current, dx, dy, scene), true);
    } else return;
    event.preventDefault();
  };

  return <dialog ref={dialog} className={styles.viewer} aria-label={text.diagram} lang={view.language} onKeyDown={onKeyDown}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.viewerBar}>
      <button type="button" className={training.iconButton} aria-label={text.diagramClose} onClick={onClose}><Cross /></button>
    </div>
    <div ref={stage} tabIndex={-1} className={styles.viewerStage} data-zoomed={zoom.scale > MIN_SCALE || undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <div className={styles.viewerArt} data-smooth={smooth || undefined}
        style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}>
        <DiagramArt diagram={view.diagram} alt={view.alt} />
      </div>
    </div>
    {view.caption && <p className={styles.viewerCaption}><RichText text={view.caption} language={view.language} /></p>}
  </dialog>;
}
