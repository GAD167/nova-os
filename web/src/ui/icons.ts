import {
  Camera,
  ChevronRight,
  CircleDashed,
  Hand,
  Keyboard,
  Languages,
  Mic,
  MicOff,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  X,
  createElement,
  type IconNode,
} from 'lucide';

export function iconSvg(node: IconNode, size = 18): string {
  const el = createElement(node);
  el.setAttribute('width', String(size));
  el.setAttribute('height', String(size));
  el.setAttribute('stroke-width', '1.8');
  return el.outerHTML;
}

export const ICONS = {
  mic: () => iconSvg(Mic, 20),
  micOff: () => iconSvg(MicOff, 20),
  stop: () => iconSvg(Square, 18),
  camera: () => iconSvg(Camera, 19),
  circle: () => iconSvg(CircleDashed, 19),
  translator: () => iconSvg(Languages, 19),
  hand: () => iconSvg(Hand, 19),
  keyboard: () => iconSvg(Keyboard, 19),
  settings: () => iconSvg(Settings, 19),
  send: () => iconSvg(Send, 16),
  close: () => iconSvg(X, 18),
  sparkles: () => iconSvg(Sparkles, 14),
  shield: () => iconSvg(ShieldCheck, 15),
  volume: () => iconSvg(Volume2, 16),
  chevron: () => iconSvg(ChevronRight, 15),
};
