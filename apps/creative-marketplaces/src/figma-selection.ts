import { name as pluginName } from '../../figma/manifest.json';

export function selectedFrame() {
  const selection = figma.currentPage.selection;
  return selection.length === 1 && selection[0].type === 'FRAME' ? selection[0] : null;
}

async function preview(node: FrameNode, limit = 720) {
  const { id, name, width, height } = node;
  const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: Math.min(1, limit / Math.max(width, height)) } });
  return { nodeId: id, label: name, preview: 'data:image/png;base64,' + figma.base64Encode(bytes) };
}

// Only the saved Study flow is limited to a single frame.
async function readSelection(single: boolean) {
  if (single) {
    const node = selectedFrame();
    return node && preview(node);
  }
  const nodes = figma.currentPage.selection;
  if (nodes.length > 4 || !nodes.every((node): node is FrameNode => node.type === 'FRAME')) return [];
  const frames = await Promise.all(nodes.map(node => preview(node)));
  // Bound the combined PNG payload even for four photographic frames. The
  // image in the preview is always the exact image sent after confirmation.
  if (frames.reduce((bytes, frame) => bytes + frame.preview.length * 0.75, 0) <= 4 * 1024 * 1024) return frames;
  return Promise.all(nodes.map(node => preview(node, 500)));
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
