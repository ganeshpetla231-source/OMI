// OMI Android app entry: start the on-device runtime, then the OMI web app with the phone styling.
import { SplashScreen } from '@capacitor/splash-screen';
import './runtime/bootstrap.js';
import '../../Frontend/src/main.jsx';
import './mobile.css';

document.documentElement.classList.add('omi-android');

// Keep the OMI launch screen until the first screen has drawn, so there is no blank flash.
const root = document.getElementById('root');
let hidden = false;
const hide = () => {
  if (hidden) return;
  hidden = true;
  requestAnimationFrame(() => requestAnimationFrame(() => { void SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => undefined); }));
};
if (root?.childElementCount) hide();
else if (root) new MutationObserver((_records, observer) => { if (root.childElementCount) { observer.disconnect(); hide(); } }).observe(root, { childList: true });
setTimeout(hide, 8000);
