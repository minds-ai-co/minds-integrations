import { mountFigmaPanel } from './figma-ui.js';
import { createLocalReview } from './figma-review.js';
import { splitDesign } from './figma-parts.js';
import mira from '../browser/fixtures/001.webp';
import noah from '../browser/fixtures/013.webp';
import nia from '../browser/fixtures/009.webp';
import luca from '../browser/fixtures/002.webp';
import asha from '../browser/fixtures/026.webp';
import jo from '../browser/fixtures/024.webp';
import elena from '../browser/fixtures/027.webp';
import marcus from '../browser/fixtures/008.webp';
import ken from '../browser/fixtures/022.webp';
import mina from '../browser/fixtures/029.webp';
import felix from '../browser/fixtures/014.webp';
import sam from '../browser/fixtures/011.webp';

const portraits = { mira, noah, nia, luca, asha, jo, elena, marcus, ken, mina, felix, sam };
mountFigmaPanel(host => createLocalReview({ host, portraits, split: splitDesign }));
