// Entry point: one bundle, three Jira surfaces. The module key in the Forge context picks the view.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import Panel from './Panel.jsx';
import Project, { Home } from './Project.jsx';
import { ErrorBox, Spinner } from './ui.jsx';
import './styles.css';

function App() {
  const [ctx, setCtx] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { view.getContext().then(setCtx, setErr); }, []);
  if (err) return <ErrorBox error={err} />;
  if (!ctx) return <Spinner />;
  const ext = ctx.extension || {};
  if (ext.type === 'jira:issueContext' || ext.issue) return <Panel issueKey={ext.issue.key} />;
  if (ext.type === 'jira:projectPage' || ext.project) return <Project projectKey={ext.project.key} />;
  return <Home />;
}

createRoot(document.getElementById('root')).render(<App />);
