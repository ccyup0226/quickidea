import './styles/theme.css';
import { QuickIdeaApp } from './app';

const mount = document.getElementById('app');
if (mount) {
  const app = new QuickIdeaApp(mount);
  app.init();
}
