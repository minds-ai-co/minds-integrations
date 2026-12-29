import { mindsExternalLink } from './figma-host.js';
import { startPanel } from './figma-selection';

interface Check { studyId: string; requestId: string; audienceId: string }
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function isCheck(value: unknown): value is Check {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 3 && uuid(item.studyId) && uuid(item.requestId) && uuid(item.audienceId);
}

const audienceKey = 'minds-last-audience';
const fileKey = 'minds-file';

// Figma hides the real file key from public plugins, so the file carries a random
// one. The Study and its checks stay in this person's own client storage.
function fileId() {
  const id = figma.root.getPluginData(fileKey);
  return uuid(id) ? id : null;
}
const studyKey = (file: string) => 'study:' + file;
const checkKey = (file: string, nodes: string) => 'check:' + file + ':' + nodes;
const selectedNodes = () => figma.currentPage.selection.map(node => node.id).join(',');

startPanel(async (type, text) => {
  if (type === 'open') {
    figma.openExternal(mindsExternalLink(text));
    return true;
  }
  if (type === 'audience') return figma.clientStorage.getAsync(audienceKey);
  if (type === 'forget') return figma.clientStorage.deleteAsync(audienceKey);
  if (type === 'file') {
    const file = fileId();
    const studyId: unknown = file && await figma.clientStorage.getAsync(studyKey(file));
    const check: unknown = file && await figma.clientStorage.getAsync(checkKey(file, selectedNodes()));
    return { name: figma.root.name, studyId: uuid(studyId) ? studyId : null, check: isCheck(check) ? check : null };
  }
  if (type === 'save-study') {
    // The panel supplies the random value because this sandbox has no crypto.
    const { studyId, newFile } = JSON.parse(text || 'null') ?? {};
    if (!uuid(studyId) || !uuid(newFile)) throw new Error('Invalid Study.');
    if (!fileId()) figma.root.setPluginData(fileKey, newFile);
    await figma.clientStorage.setAsync(studyKey(fileId()!), studyId);
    return true;
  }
  if (type === 'save-check') {
    const { nodes, ...check } = JSON.parse(text || 'null') ?? {};
    const file = fileId();
    if (!file || !isCheck(check) || typeof nodes !== 'string' || !/^[0-9:;,I]{1,400}$/.test(nodes)) throw new Error('Invalid check.');
    await figma.clientStorage.setAsync(checkKey(file, nodes), check);
    await figma.clientStorage.setAsync(audienceKey, check.audienceId);
    return true;
  }
  throw new Error('Unsupported action.');
});
