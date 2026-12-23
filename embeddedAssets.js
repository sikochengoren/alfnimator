// Embedded asset manifest for standalone Bun executable (zero runtime disk reads for UI/vendor assets)

import indexHtml from './public/index.html' with { type: 'file' };
import cssComponents from './public/css/components.css' with { type: 'file' };
import cssHome from './public/css/home.css' with { type: 'file' };
import cssTheme from './public/css/theme.css' with { type: 'file' };
import cssWorkspace from './public/css/workspace.css' with { type: 'file' };

import jsApi from './public/js/api.js' with { type: 'file' };
import jsApp from './public/js/app.js' with { type: 'file' };
import jsI18n from './public/js/i18n.js' with { type: 'file' };
import jsShortcuts from './public/js/shortcuts.js' with { type: 'file' };

import jsBrushes from './public/js/engine/brushes.js' with { type: 'file' };
import jsCanvasEngine from './public/js/engine/canvasEngine.js' with { type: 'file' };
import jsCompositor from './public/js/engine/compositor.js' with { type: 'file' };
import jsDubbing from './public/js/engine/dubbing.js' with { type: 'file' };
import jsEditingEngine from './public/js/engine/editingEngine.js' with { type: 'file' };
import jsExporter from './public/js/engine/exporter.js' with { type: 'file' };
import jsProjectModel from './public/js/engine/projectModel.js' with { type: 'file' };
import jsTimelapse from './public/js/engine/timelapse.js' with { type: 'file' };
import jsTools from './public/js/engine/tools.js' with { type: 'file' };

import jsColorPicker from './public/js/ui/colorPicker.js' with { type: 'file' };
import jsCompositorUI from './public/js/ui/compositorUI.js' with { type: 'file' };
import jsDialog from './public/js/ui/dialog.js' with { type: 'file' };
import jsEditingUI from './public/js/ui/editingUI.js' with { type: 'file' };
import jsLayersPanel from './public/js/ui/layersPanel.js' with { type: 'file' };
import jsTimeline from './public/js/ui/timeline.js' with { type: 'file' };

import vendorPerfectFreehand from './node_modules/perfect-freehand/dist/esm/index.mjs' with { type: 'file' };
import vendorMp4Muxer from './node_modules/mp4-muxer/build/mp4-muxer.mjs' with { type: 'file' };
import vendorFaCss from './node_modules/@fortawesome/fontawesome-free/css/all.min.css' with { type: 'file' };

import faBrandsTtf from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-brands-400.ttf' with { type: 'file' };
import faBrandsWoff2 from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-brands-400.woff2' with { type: 'file' };
import faRegularTtf from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-regular-400.ttf' with { type: 'file' };
import faRegularWoff2 from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-regular-400.woff2' with { type: 'file' };
import faSolidTtf from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-solid-900.ttf' with { type: 'file' };
import faSolidWoff2 from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-solid-900.woff2' with { type: 'file' };
import faV4Ttf from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-v4compatibility.ttf' with { type: 'file' };
import faV4Woff2 from './node_modules/@fortawesome/fontawesome-free/webfonts/fa-v4compatibility.woff2' with { type: 'file' };

/**
 * URL pathname -> { path: embeddedAssetPath, type: contentType } map.
 */
export const EMBEDDED_ASSETS = new Map([
  ['/', { path: indexHtml, type: 'text/html; charset=utf-8' }],
  ['/index.html', { path: indexHtml, type: 'text/html; charset=utf-8' }],
  ['/css/components.css', { path: cssComponents, type: 'text/css; charset=utf-8' }],
  ['/css/home.css', { path: cssHome, type: 'text/css; charset=utf-8' }],
  ['/css/theme.css', { path: cssTheme, type: 'text/css; charset=utf-8' }],
  ['/css/workspace.css', { path: cssWorkspace, type: 'text/css; charset=utf-8' }],

  ['/js/api.js', { path: jsApi, type: 'application/javascript; charset=utf-8' }],
  ['/js/app.js', { path: jsApp, type: 'application/javascript; charset=utf-8' }],
  ['/js/i18n.js', { path: jsI18n, type: 'application/javascript; charset=utf-8' }],
  ['/js/shortcuts.js', { path: jsShortcuts, type: 'application/javascript; charset=utf-8' }],

  ['/js/engine/brushes.js', { path: jsBrushes, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/canvasEngine.js', { path: jsCanvasEngine, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/compositor.js', { path: jsCompositor, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/dubbing.js', { path: jsDubbing, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/editingEngine.js', { path: jsEditingEngine, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/exporter.js', { path: jsExporter, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/projectModel.js', { path: jsProjectModel, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/timelapse.js', { path: jsTimelapse, type: 'application/javascript; charset=utf-8' }],
  ['/js/engine/tools.js', { path: jsTools, type: 'application/javascript; charset=utf-8' }],

  ['/js/ui/colorPicker.js', { path: jsColorPicker, type: 'application/javascript; charset=utf-8' }],
  ['/js/ui/compositorUI.js', { path: jsCompositorUI, type: 'application/javascript; charset=utf-8' }],
  ['/js/ui/dialog.js', { path: jsDialog, type: 'application/javascript; charset=utf-8' }],
  ['/js/ui/editingUI.js', { path: jsEditingUI, type: 'application/javascript; charset=utf-8' }],
  ['/js/ui/layersPanel.js', { path: jsLayersPanel, type: 'application/javascript; charset=utf-8' }],
  ['/js/ui/timeline.js', { path: jsTimeline, type: 'application/javascript; charset=utf-8' }],

  ['/vendor/perfect-freehand.mjs', { path: vendorPerfectFreehand, type: 'application/javascript; charset=utf-8' }],
  ['/vendor/mp4-muxer.mjs', { path: vendorMp4Muxer, type: 'application/javascript; charset=utf-8' }],
  ['/vendor/fontawesome/css/all.min.css', { path: vendorFaCss, type: 'text/css; charset=utf-8' }],

  ['/vendor/fontawesome/webfonts/fa-brands-400.ttf', { path: faBrandsTtf, type: 'font/ttf' }],
  ['/vendor/fontawesome/webfonts/fa-brands-400.woff2', { path: faBrandsWoff2, type: 'font/woff2' }],
  ['/vendor/fontawesome/webfonts/fa-regular-400.ttf', { path: faRegularTtf, type: 'font/ttf' }],
  ['/vendor/fontawesome/webfonts/fa-regular-400.woff2', { path: faRegularWoff2, type: 'font/woff2' }],
  ['/vendor/fontawesome/webfonts/fa-solid-900.ttf', { path: faSolidTtf, type: 'font/ttf' }],
  ['/vendor/fontawesome/webfonts/fa-solid-900.woff2', { path: faSolidWoff2, type: 'font/woff2' }],
  ['/vendor/fontawesome/webfonts/fa-v4compatibility.ttf', { path: faV4Ttf, type: 'font/ttf' }],
  ['/vendor/fontawesome/webfonts/fa-v4compatibility.woff2', { path: faV4Woff2, type: 'font/woff2' }],
]);
