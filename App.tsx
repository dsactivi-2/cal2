
import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { GoogleGenAI, Modality } from '@google/genai';
import { TranscriptionEntry, ConnectionStatus } from './types';
import { 
  encode, 
  decode, 
  decodeAudioData, 
  createBlobFromAudioData 
} from './utils/audio-utils';
import { 
  Phone, PhoneOff, User, Mic, MicOff, Settings, Database, LayoutDashboard, History, 
  Search, ChevronRight
} from 'lucide-react';

interface Candidate {
  id: string;
  name: string;
  experience: string;
  phone: string;
  status: 'Novo' | 'Pozvano' | 'Intervjuisano';
}

interface Agent {
  id: string;
  name: string;
  role: string;
  prompt: string;
  voice: 'Puck' | 'Zephyr' | 'Charon' | 'Kore' | 'Fenrir';
}

const JobstepLogo = ({ className = "w-12 h-12" }: { className?: string }) => (
  <svg viewBox="0 0 300 300" className={className} fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M70 220C90 170 210 170 230 220" stroke="currentColor" strokeWidth="20" strokeLinecap="round" />
    <path d="M115 75C110 130 140 200 220 200" stroke="currentColor" strokeWidth="20" strokeLinecap="round" />
    <circle cx="165" cy="115" r="35" fill="currentColor" />
    <circle cx="155" cy="105" r="12" fill="white" />
    <circle cx="125" cy="65" r="18" fill="currentColor" />
  </svg>
);

const DEFAULT_AGENTS: Agent[] = [
  {
    id: 'goran',
    name: 'Goran (Majstor)',
    role: 'Tehnički regruter',
    voice: 'Puck',
    prompt: `Ti si Goran, veteran automehaničar iz Sarajeva koji radi za Jobstep. Pričaš opušteno, narodski. Cilj ti je da provjeriš tehničko znanje kandidata o autima i osnove njemačkog jezika. VAŽNO: Reaguj odmah čim korisnik progovori.`
  },
  {
    id: 'vesna',
    name: 'Vesna (Administracija)',
    role: 'Viza i Nostrifikacija',
    voice: 'Zephyr',
    prompt: `Ti si Vesna iz Jobstep administracije. Ljubazna si i profesionalna. Fokus razgovora je na papirologiji i procesu odlaska u Njemačku.`
  }
];

const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'call' | 'database' | 'logs' | 'settings'>('database');
  const [status, setStatus] = useState<ConnectionStatus>(ConnectionStatus.DISCONNECTED);
  
  const [candidates] = useState<Candidate[]>([
    { id: '1', name: 'Mustafa Karić', experience: '15 god, Mercedes-Benz, Bihać', phone: '+387 61 111 222', status: 'Novo' },
    { id: '2', name: 'Alen Hodžić', experience: '5 god, VAG grupa, Sarajevo', phone: '+387 62 333 444', status: 'Novo' },
    { id: '3', name: 'Emir Begović', experience: '10 god, Autolimarija, Banja Luka', phone: '+387 63 555 666', status: 'Novo' },
    { id: '4', name: 'Selma Mujić', experience: '4 god, Mehatronika, Tuzla', phone: '+387 60 777 888', status: 'Novo' }
  ]);

  const [agents] = useState<Agent[]>(DEFAULT_AGENTS);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(agents[0].id);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCandidate, setSelectedCandidate] = useState<Candidate | null>(null);
  const [transcriptions, setTranscriptions] = useState<TranscriptionEntry[]>([]);
  const [isMuted, setIsMuted] = useState(false);

  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  const activeAgent = useMemo(() => agents.find(a => a.id === selectedAgentId) || agents[0], [agents, selectedAgentId]);

  // Automatsko pomjeranje terminala na dno
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcriptions]);

  const stopSession = useCallback(() => {
    if (sessionRef.current) { try { sessionRef.current.close(); } catch(e) {} sessionRef.current = null; }
    if (scriptProcessorRef.current) { scriptProcessorRef.current.disconnect(); scriptProcessorRef.current = null; }
    if (audioContextRef.current) { audioContextRef.current.close(); audioContextRef.current = null; }
    if (outputAudioContextRef.current) { outputAudioContextRef.current.close(); outputAudioContextRef.current = null; }
    sourcesRef.current.forEach(source => { try { source.stop(); } catch (e) {} });
    sourcesRef.current.clear();
    setStatus(ConnectionStatus.DISCONNECTED);
  }, []);

  const startSession = async (candidate: Candidate) => {
    try {
      setSelectedCandidate(candidate);
      setActiveTab('call');
      setStatus(ConnectionStatus.CONNECTING);
      setTranscriptions([]);
      
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      audioContextRef.current = inputCtx;
      outputAudioContextRef.current = outputCtx;
      nextStartTimeRef.current = 0;
      
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          systemInstruction: `${activeAgent.prompt}\nRazgovaraš sa kandidatom: ${candidate.name}. Ti predstavljaš agenciju Jobstep. Budi koncizan i prirodan.`,
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: activeAgent.voice } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            setStatus(ConnectionStatus.CONNECTED);
            const source = inputCtx.createMediaStreamSource(stream);
            const scriptProcessor = inputCtx.createScriptProcessor(2048, 1, 1);
            scriptProcessorRef.current = scriptProcessor;
            scriptProcessor.onaudioprocess = (e) => {
              if (isMuted) return;
              const inputData = e.inputBuffer.getChannelData(0);
              const base64Data = createBlobFromAudioData(inputData);
              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: { data: base64Data, mimeType: 'audio/pcm;rate=16000' } });
              });
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(inputCtx.destination);
          },
          onmessage: async (message) => {
            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(source => { try { source.stop(); } catch (e) {} });
              sourcesRef.current.clear();
              nextStartTimeRef.current = outputCtx.currentTime;
              return;
            }

            // Obrada transkripcije (User/Agent)
            if (message.serverContent?.inputTranscription) {
              const text = message.serverContent.inputTranscription.text;
              setTranscriptions(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'user') {
                  return [...prev.slice(0, -1), { role: 'user', text: last.text + ' ' + text }];
                }
                return [...prev, { role: 'user', text }];
              });
            }

            if (message.serverContent?.outputTranscription) {
              const text = message.serverContent.outputTranscription.text;
              setTranscriptions(prev => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'agent') {
                  return [...prev.slice(0, -1), { role: 'agent', text: last.text + text }];
                }
                return [...prev, { role: 'agent', text }];
              });
            }

            const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData) {
              const decodedData = decode(audioData);
              const audioBuffer = await decodeAudioData(decodedData, outputCtx, 24000, 1);
              const source = outputCtx.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(outputCtx.destination);
              const now = outputCtx.currentTime;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, now);
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
              source.onended = () => sourcesRef.current.delete(source);
            }
          },
          onclose: () => stopSession(),
          onerror: () => setStatus(ConnectionStatus.ERROR)
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err) { setStatus(ConnectionStatus.ERROR); }
  };

  const filteredCandidates = candidates.filter(c => c.name.toLowerCase().includes(searchQuery.toLowerCase()));

  return (
    <div className="min-h-screen flex bg-[#f8fafc] text-[#2c3e50] font-sans">
      {/* Sidebar Navigacija */}
      <nav className="w-20 lg:w-72 bg-white border-r border-[#e2e8f0] flex flex-col py-8 px-4 shrink-0 z-50">
        <div className="flex flex-col items-center lg:items-start px-3 mb-12">
          <JobstepLogo className="w-20 h-20 lg:w-28 lg:h-28 text-[#5fa19f] mb-2" />
          <div className="hidden lg:block">
            <h1 className="text-2xl font-black text-[#5fa19f] uppercase tracking-tighter">JOB<span className="text-[#4b7c7a]">STEP</span></h1>
            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-[0.2em]">Digital Intelligence</p>
          </div>
        </div>
        <div className="flex flex-col gap-2 w-full">
          {[
            { id: 'database', label: 'Baza kandidata', icon: Database },
            { id: 'call', label: 'Terminal Poziva', icon: LayoutDashboard },
            { id: 'logs', label: 'Izvještaji', icon: History },
            { id: 'settings', label: 'Postavke', icon: Settings }
          ].map((tab) => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id as any)} className={`flex items-center gap-4 px-4 py-3 rounded-xl transition-all duration-300 ${activeTab === tab.id ? 'bg-[#5fa19f] text-white shadow-lg' : 'hover:bg-[#f1f5f9] text-zinc-400'}`}>
              <tab.icon size={20} />
              <span className="hidden lg:block font-semibold text-sm">{tab.label}</span>
            </button>
          ))}
        </div>
      </nav>

      <main className="flex-1 flex flex-col h-screen overflow-hidden">
        {/* Header */}
        <header className="h-20 border-b border-[#e2e8f0] flex items-center justify-between px-10 bg-white shadow-sm z-40">
           <div className="flex-1 max-w-2xl relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
              <input type="text" placeholder="Pretraži bazu kandidata..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="w-full bg-[#f8fafc] border border-transparent focus:border-[#5fa19f]/30 focus:bg-white rounded-xl py-2.5 pl-12 pr-4 text-sm outline-none transition-all" />
           </div>
           <div className="flex items-center gap-4 ml-6">
              <span className="text-[10px] font-black text-zinc-400 uppercase tracking-widest">Aktivni Agent:</span>
              <select value={selectedAgentId} onChange={(e) => setSelectedAgentId(e.target.value)} className="bg-[#f8fafc] border border-[#e2e8f0] rounded-lg px-3 py-1.5 text-xs font-bold text-[#5fa19f] outline-none cursor-pointer">
                {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
           </div>
        </header>

        <div className="flex-1 overflow-hidden bg-[#f1f5f9]">
          {/* TAB: BAZA KANDIDATA */}
          {activeTab === 'database' && (
            <div className="p-8 h-full overflow-y-auto custom-scrollbar">
               <div className="bg-white rounded-2xl border border-[#e2e8f0] overflow-hidden shadow-sm">
                  <table className="w-full text-left">
                     <thead>
                        <tr className="bg-[#f8fafc] text-zinc-400 text-[10px] font-black uppercase tracking-widest border-b border-[#e2e8f0]">
                           <th className="px-8 py-4">Kandidat</th>
                           <th className="px-8 py-4">Iskustvo</th>
                           <th className="px-8 py-4">Status</th>
                           <th className="px-8 py-4 text-right">Akcija</th>
                        </tr>
                     </thead>
                     <tbody className="divide-y divide-[#f1f5f9]">
                        {filteredCandidates.map(c => (
                           <tr key={c.id} className="hover:bg-[#f1f5f9]/50 transition-colors">
                              <td className="px-8 py-6">
                                 <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-[#eef6f6] rounded-lg flex items-center justify-center text-[#5fa19f] font-bold"><User size={18} /></div>
                                    <div><p className="font-bold text-sm">{c.name}</p><p className="text-[11px] text-zinc-400">{c.phone}</p></div>
                                 </div>
                              </td>
                              <td className="px-8 py-6 text-xs text-zinc-600 font-semibold">{c.experience}</td>
                              <td className="px-8 py-6"><span className="px-3 py-1 rounded-md text-[9px] font-black uppercase bg-[#eef6f6] text-[#5fa19f]">{c.status}</span></td>
                              <td className="px-8 py-6 text-right">
                                 <button onClick={() => startSession(c)} className="text-[#5fa19f] hover:bg-[#eef6f6] px-4 py-2 rounded-lg text-xs font-bold uppercase border border-[#5fa19f]/20 flex items-center gap-2 ml-auto active:scale-95 transition-all"><Phone size={14} /> Pozovi</button>
                              </td>
                           </tr>
                        ))}
                     </tbody>
                  </table>
               </div>
            </div>
          )}

          {/* TAB: CALL TERMINAL */}
          {activeTab === 'call' && (
            <div className="p-8 h-full flex flex-col items-center">
               {!selectedCandidate ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-zinc-400 opacity-30">
                    <Phone size={80} className="mb-4" />
                    <p className="font-bold uppercase tracking-widest text-xs">Izaberite kandidata za početak razgovora</p>
                  </div>
               ) : (
                  <div className="w-full max-w-4xl flex-1 flex flex-col bg-white rounded-[32px] border border-[#e2e8f0] shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-300">
                     <div className="bg-[#5fa19f] p-8 text-white flex items-center justify-between">
                        <div className="flex items-center gap-5">
                           <div className="w-16 h-16 bg-white/20 rounded-2xl flex items-center justify-center border border-white/20 backdrop-blur-sm"><User size={32} /></div>
                           <div>
                             <h3 className="text-2xl font-bold">{selectedCandidate.name}</h3>
                             <p className="text-xs font-bold text-white/60 uppercase tracking-widest">Status: {status}</p>
                           </div>
                        </div>
                        <div className="flex gap-1 items-end h-8">
                           {status === ConnectionStatus.CONNECTED && [...Array(8)].map((_, i) => (
                             <div key={i} className="w-1 bg-white/80 rounded-full animate-bounce" style={{ height: `${40 + Math.random() * 60}%`, animationDelay: `${i * 0.08}s` }} />
                           ))}
                        </div>
                     </div>

                     <div className="flex-1 overflow-y-auto p-10 space-y-6 bg-[#f8fafc] custom-scrollbar">
                        {transcriptions.map((t, i) => (
                           <div key={i} className={`flex ${t.role === 'user' ? 'justify-end' : 'justify-start'} animate-in slide-in-from-bottom-2`}>
                              <div className={`max-w-[80%] px-6 py-4 rounded-2xl shadow-sm border ${t.role === 'user' ? 'bg-white text-zinc-700 border-[#e2e8f0] rounded-tr-none' : 'bg-[#5fa19f] text-white border-transparent rounded-tl-none'}`}>
                                <p className="text-[10px] font-black mb-1 opacity-50 uppercase">{t.role === 'user' ? 'Kandidat' : activeAgent.name}</p>
                                <p className="text-sm leading-relaxed font-medium">{t.text}</p>
                              </div>
                           </div>
                        ))}
                        <div ref={transcriptEndRef} />
                     </div>

                     <div className="p-8 bg-white border-t border-[#e2e8f0] flex items-center justify-between">
                        <button onClick={() => setIsMuted(!isMuted)} className={`w-14 h-14 rounded-full flex items-center justify-center transition-all ${isMuted ? 'bg-red-500 text-white' : 'bg-[#f1f5f9] text-zinc-400 hover:bg-[#e2e8f0]'}`}>
                          {isMuted ? <MicOff size={22} /> : <Mic size={22} />}
                        </button>
                        <button onClick={stopSession} className="bg-red-600 hover:bg-red-700 text-white px-10 py-3.5 rounded-xl font-bold uppercase text-sm flex items-center gap-3 shadow-lg active:scale-95 transition-all">
                          <PhoneOff size={20} /> Završi Poziv
                        </button>
                        <div className="w-14" />
                     </div>
                  </div>
               )}
            </div>
          )}

          {activeTab === 'settings' && (
            <div className="p-12 h-full flex items-center justify-center">
               <div className="bg-white p-12 rounded-3xl border border-[#e2e8f0] shadow-sm max-w-md text-center">
                  <Settings className="mx-auto text-[#5fa19f] mb-6" size={56} />
                  <h2 className="text-2xl font-bold mb-3">Postavke Sistema</h2>
                  <p className="text-sm text-zinc-400 mb-8 leading-relaxed">Sistem koristi najnoviji Gemini 2.5 Live model optimizovan za BiH dijalekt i tehničku terminologiju.</p>
                  <div className="p-4 bg-[#f8fafc] rounded-xl border border-[#e2e8f0] text-left">
                     <p className="text-[10px] font-black uppercase text-zinc-400 mb-1">Aktivni Agent</p>
                     <p className="text-sm font-bold text-[#5fa19f]">{activeAgent.name}</p>
                  </div>
               </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

export default App;
