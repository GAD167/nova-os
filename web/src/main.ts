import './styles/main.css';
import { NovaApp } from './ui/app';

const canvas = document.getElementById('aether-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('app-hud') as HTMLElement | null;

if (canvas && hudRoot) {
  new NovaApp(canvas, hudRoot);
}
