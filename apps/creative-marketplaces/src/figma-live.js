import { createFigmaStudy } from './figma-study.js';
import { mountFigmaPanel } from './figma-ui.js';

mountFigmaPanel(host => createFigmaStudy({ gatewayUrl: CREATIVE_GATEWAY_URL, host }));
