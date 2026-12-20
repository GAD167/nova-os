export type HologramForm =
  | 'ambient'
  | 'coding'
  | 'vision'
  | 'creative'
  | 'translator'
  | 'schedule'
  | 'confirm';

export const HOLOGRAM_FORMS: readonly HologramForm[] = [
  'ambient',
  'coding',
  'vision',
  'creative',
  'translator',
  'schedule',
  'confirm',
] as const;

export type NovaState =
  | 'IDLE_ARMED'
  | 'WAKE_TRIGGERED'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'AWAITING_CONFIRM'
  | 'EXECUTING'
  | 'MUTED';

export type ProviderId = 'freeai' | 'groq' | 'openrouter' | 'nvidia';

export type ModelSlot = 'fast' | 'coding' | 'reasoning' | 'vision';

export type FreeAiRouteMode = 'proxy' | 'direct';

export type NvidiaRouteMode = 'companion' | 'relay' | 'direct';

export type QualityTier = 'high' | 'balanced' | 'low';

export type ReplyLanguage = 'english' | 'tanglish';

export interface ProviderModels {
  fast: string;
  coding: string;
  reasoning: string;
  vision: string;
}

export interface OpenAiTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface NovaSettings {
  freeAiApiKey: string;
  freeAiRouteMode: FreeAiRouteMode;
  freeAiProxyUrl: string;
  freeAiModels: ProviderModels;

  groqApiKey: string;
  groqModel: string;

  openRouterApiKey: string;
  openRouterModel: string;

  nvidiaApiKey: string;
  nvidiaRouteMode: NvidiaRouteMode;
  companionProxyUrl: string;
  relayWorkerUrl: string;
  nvidiaModels: ProviderModels;

  firstByteTimeoutMs: number;
  voiceSilenceMs: number;
  visionProvider: 'auto' | ProviderId;
  visionModel: string;

  replyLanguage: ReplyLanguage;
  translatorTargetLang: string;
  translatorSourceLang: string;
  voiceName: string;
  speechRate: number;

  clapEnabled: boolean;
  voiceWakeEnabled: boolean;
  clapSnrThreshold: number;
  clapAmbientFloor: number;
  clapZcrThreshold: number;

  gestureEnabled: boolean;
  qualityTier: QualityTier | 'auto';
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ModelInfo {
  id: string;
  label?: string;
}

export interface ActiveBrainBadge {
  provider: ProviderId;
  model: string;
  latencyMs?: number;
  fallbackUsed: boolean;
  error?: string;
}

export interface TranslationEntry {
  id: string;
  timestamp: number;
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
}

export interface ActionEnvelope {
  id: string;
  action: string;
  params: Record<string, unknown>;
  risk: 'LOW' | 'MEDIUM' | 'HIGH';
  summary: string;
  onConfirm: () => Promise<void> | void;
  onCancel?: () => void;
}

export interface FftBands {
  bass: number;
  mid: number;
  high: number;
  energy: number;
}

export type GestureEvent =
  | { type: 'orbit'; dx: number; dy: number }
  | { type: 'zoom'; delta: number }
  | { type: 'explode'; delta: number }
  | { type: 'point'; x: number; y: number }
  | { type: 'fist_reset' }
  | { type: 'stop' }
  | { type: 'swipe'; direction: 'left' | 'right' }
  | { type: 'grab'; active: boolean; x: number; y: number }
  | { type: 'wave' };

export type WorkbenchStyle = 'pbr' | 'hologram' | 'wireframe';
export type SliceAxis = 'none' | 'x' | 'y' | 'z';
export type TransformMode = 'off' | 'translate' | 'rotate' | 'scale';
export type HardwarePrimitiveKind =
  | 'pcb_board'
  | 'sensor_pod'
  | 'cylinder_motor'
  | 'battery_pack'
  | 'housing_box'
  | 'connector_pin';
