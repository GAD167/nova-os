import {
  Box,
  Camera,
  ChevronRight,
  CircleDashed,
  Download,
  Eye,
  EyeOff,
  Hand,
  Keyboard,
  Languages,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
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
  box: () => iconSvg(Box, 19),
  mic: () => iconSvg(Mic, 20),
  micOff: () => iconSvg(MicOff, 20),
  stop: () => iconSvg(Square, 18),
  camera: () => iconSvg(Camera, 19),
  circle: () => iconSvg(CircleDashed, 19),
  download: () => iconSvg(Download, 15),
  eye: () => iconSvg(Eye, 14),
  eyeOff: () => iconSvg(EyeOff, 14),
  plus: () => iconSvg(Plus, 15),
  reset: () => iconSvg(RotateCcw, 15),
  trash: () => iconSvg(Trash2, 14),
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
