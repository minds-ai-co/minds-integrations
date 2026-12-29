import { designParts } from '@minds/creative-review';

/** Cut one exported frame into the parts that are sent. Short frames stay untouched. */
export async function splitDesign(preview) {
  const image = new Image();
  image.src = preview;
  await image.decode();
  const parts = designParts(image.naturalHeight);
  if (parts.length === 1) return [preview];
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  return parts.map(({ top, height }) => {
    canvas.width = image.naturalWidth;
    canvas.height = height;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, height);
    context.drawImage(image, 0, -top);
    return canvas.toDataURL('image/jpeg', 0.9);
  });
}
