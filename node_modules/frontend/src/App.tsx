import { useState } from 'react';
import './index.css';

function App() {
  const [status] = useState('Idle');

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-900 text-white p-8">
      <header className="mb-12 text-center">
        <h1 className="text-5xl font-extrabold mb-4 text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-emerald-400">
          Autonomous SDLC Pipeline
        </h1>
        <p className="text-xl text-slate-400">Command Center &amp; Agent Live Feed</p>
      </header>

      <main className="w-full max-w-4xl bg-slate-800 rounded-xl shadow-2xl overflow-hidden border border-slate-700">
        <div className="p-6 border-b border-slate-700 flex justify-between items-center bg-slate-800/50">
          <h2 className="text-2xl font-bold flex items-center gap-3">
            <span className="w-3 h-3 rounded-full bg-emerald-500 animate-pulse"></span>
            System Status: {status}
          </h2>
          <button className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg font-medium transition-colors">
            Trigger Mock Event
          </button>
        </div>

        <div className="p-6 h-96 overflow-y-auto font-mono text-sm space-y-4 bg-slate-950">
          {/* Mock log entries */}
          <div className="text-slate-500">[10:00:00] <span className="text-blue-400">System</span> initialized successfully.</div>
          <div className="text-slate-500">[10:00:05] <span className="text-emerald-400">QueueWorker</span> waiting for GitHub webhook events…</div>
        </div>
      </main>
    </div>
  );
}

export default App;
