import { DESIGN_HEIGHT, DESIGN_SIDE } from '@minds/creative-review';
import { name as pluginName } from '../../figma/manifest.json';

export function selectedFrame() {
  const selection = figma.currentPage.selection;
  return selection.length === 1 && selection[0].type === 'FRAME' ? selection[0] : null;
}

async function preview(node: FrameNode, scale: number, format: 'PNG' | 'JPG' = 'PNG') {
  const bytes = await node.exportAsync({ format, constraint: { type: 'SCALE', value: Math.min(1, scale) } });
  const type = format === 'PNG' ? 'png' : 'jpeg';
  return { nodeId: node.id, label: node.name, preview: 'data:image/' + type + ';base64,' + figma.base64Encode(bytes) };
}

// Limit the width so text stays readable. The panel cuts long pages into parts before sending.
const readable = (node: FrameNode, width = DESIGN_SIDE) => Math.min(width / node.width, DESIGN_HEIGHT / node.height);
const maxBytes = 3.5 * 1024 * 1024;

// Only the saved Study flow is limited to a single frame.
async function readSelection(single: boolean) {
  if (single) {
    const node = selectedFrame();
    return node && preview(node, 720 / Math.max(node.width, node.height));
  }
  const nodes = figma.currentPage.selection;
  if (nodes.length > 4 || !nodes.every((node): node is FrameNode => node.type === 'FRAME')) return [];
  // Bound the combined payload even for four photographic frames. Compress
  // before giving up resolution. The preview is always the image that is sent.
  for (const [format, width] of [['PNG', DESIGN_SIDE], ['JPG', DESIGN_SIDE], ['JPG', 1024]] as const) {
    const frames = await Promise.all(nodes.map(node => preview(node, readable(node, width), format)));
    if (frames.reduce((bytes, frame) => bytes + frame.preview.length * 0.75, 0) <= maxBytes) return frames;
  }
  throw new Error('These frames are too large together. Select fewer or smaller frames.');
}

// The local preview supplies no action handler, so it can only read the selection.
export function startPanel(handle?: (type: string, text?: string) => Promise<unknown>, single = !!handle) {
  figma.showUI(__html__, { title: pluginName, width: 380, height: 520, themeColors: true });
  figma.on('selectionchange', () => figma.ui.postMessage({ type: 'selection-change' }));
  figma.ui.onmessage = async (message: { type: string; requestId: string; text?: string }) => {
    if (!message?.requestId) return;
    try {
      const result = message.type === 'selection' ? await readSelection(single) : await handle?.(message.type, message.text);
      figma.ui.postMessage({ requestId: message.requestId, result: result ?? null });
    } catch (error) {
      figma.ui.postMessage({ requestId: message.requestId, error: error instanceof Error ? error.message : 'Unable to read this frame.' });
    }
  };
}
