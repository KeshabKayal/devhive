import { useState, useEffect, useRef } from 'react';
import './index.css';

interface LogEntry {
  time: string;
  message: string;
}

/** Turn URLs in log messages into clickable links */
function linkify(text: string): (string | React.ReactNode)[] {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, i) =>
    urlRegex.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="text-blue-400 hover:text-blue-300 underline"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function App() {
  const [status, setStatus] = useState('Idle');
  const [logs, setLogs] = useState<LogEntry[]>([
    { time: new Date().toLocaleTimeString(), message: 'System initialized successfully.' },
    { time: new Date().toLocaleTimeString(), message: 'QueueWorker waiting for GitHub webhook events...' }
  ]);
  const logsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimeout: number | null = null;
    let isMounted = true;

    function connect() {
      if (!isMounted) return;

      const ws = new WebSocket('ws://localhost:3001');
      socket = ws;

      ws.onopen = () => {
        if (!isMounted) return;
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Connected to backend WebSocket.' }]);
      };

      ws.onmessage = (event) => {
        if (!isMounted) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'agent:status') {
            setStatus(msg.data.status);
          } else if (msg.type === 'log') {
            setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: msg.data }]);
          }
        } catch (err) {
          console.error('Error parsing WS message', err);
        }
      };

      ws.onclose = () => {
        if (!isMounted) return;
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Disconnected from backend WebSocket. Reconnecting in 3s...' }]);
        
        reconnectTimeout = window.setTimeout(() => {
          connect();
        }, 3000);
      };

      ws.onerror = (err) => {
        console.error('WebSocket error:', err);
        ws.close();
      };
    }

    connect();

    return () => {
      isMounted = false;
      if (socket) socket.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, []);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const handleTriggerMockEvent = async () => {
    try {
      const response = await fetch('http://localhost:3001/api/mock/github', {
        method: 'POST',
      });
      if (!response.ok) {
        throw new Error('Network response was not ok');
      }
    } catch (error) {
      console.error('Failed to trigger mock event', error);
      setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Failed to trigger mock event. Ensure backend is running.' }]);
    }
  };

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
            <span className={`w-3 h-3 rounded-full ${status === 'WORKING' || status === 'PROCESSING' ? 'bg-amber-500' : 'bg-emerald-500'} animate-pulse`}></span>
            System Status: {status}
          </h2>
          <button 
            onClick={handleTriggerMockEvent}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg font-medium transition-colors"
          >
            Trigger Mock Event
          </button>
        </div>

        <div className="p-6 h-96 overflow-y-auto font-mono text-sm space-y-4 bg-slate-950">
          {logs.map((log, idx) => (
            <div key={idx} className="text-slate-500">
              [{log.time}] <span className="text-slate-300">{linkify(log.message)}</span>
            </div>
          ))}
          <div ref={logsEndRef} />
        </div>
      </main>
    </div>
  );
}

export default App;
