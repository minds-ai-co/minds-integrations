import { mindsExternalLink } from './figma-host.js';
import { selectedFrame, startPanel } from './figma-selection';

interface Review {
  studyId: string; draftPlanId: string; revision: number; audienceId: string; nodeId: string;
}
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function isReview(value: unknown): value is Review {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 5 && uuid(item.studyId) && uuid(item.draftPlanId)
    && uuid(item.audienceId) && Number.isSafeInteger(item.revision) && Number(item.revision) > 0
    && typeof item.nodeId === 'string' && /^[0-9]+:[0-9]+$/.test(item.nodeId);
}

const audienceKey = 'minds-last-audience';
const reviewKey = 'minds-frame-review';

async function handle(type: string, text?: string) {
  if (type === 'open') {
    figma.openExternal(mindsExternalLink(text));
    return true;
  }
  if (type === 'audience') return figma.clientStorage.getAsync(audienceKey);
  if (type === 'forget') return figma.clientStorage.deleteAsync(audienceKey);
  if (type === 'save-state') {
    const saved: unknown = JSON.parse(text || 'null');
    if (!isReview(saved)) throw new Error('Invalid review.');
    const node = await figma.getNodeByIdAsync(saved.nodeId);
    if (node?.type !== 'FRAME') throw new Error('The frame was removed.');
    // Only the lookup key goes into the file. No credentials, frame bytes or findings.
    await figma.clientStorage.setAsync('review:' + saved.studyId, saved);
    await figma.clientStorage.setAsync(audienceKey, saved.audienceId);
    node.setPluginData(reviewKey, saved.studyId);
    return true;
  }
  const node = selectedFrame();
  if (type === 'get-state') {
    const key = node?.getPluginData(reviewKey);
    const saved: unknown = uuid(key) ? await figma.clientStorage.getAsync('review:' + key) : null;
    return isReview(saved) && saved.nodeId === node?.id && saved.studyId === key ? saved : null;
  }
  if (type !== 'export' || !node || node.id !== text) throw new Error('Select one frame in Figma.');
  const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 } });
  if (selectedFrame()?.id !== node.id) throw new Error('The selection changed. Review the new frame.');
  if (bytes.length > 25 * 1024 * 1024) throw new Error('Selected artwork is too large. Export a smaller frame.');
  return { bytes, label: node.name, nodeId: node.id, nodeType: node.type };
}

startPanel(handle);
