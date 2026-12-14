import React, { useEffect, useState } from 'react';
import { BookOpen, Check, Copy, Download, Scale, Terminal } from 'lucide-react';
import { apiRequest } from '../api';

interface CoreDocsPayload {
  licenseName: string;
  licenseText: string;
  creditsText: string;
  installGuideText: string;
  installScriptText: string;
}

interface CreditItem {
  title: string;
  description: string;
}

interface CreditSection {
  heading: string;
  items: CreditItem[];
}

const CREDIT_SECTIONS: CreditSection[] = [
  {
    heading: 'Ecosystem & Software Integrations',
    items: [
      {
        title: 'DVSwitch Project (Analog_Bridge, MMDVM_Bridge, DVSwitch.sh, pyUC)',
        description:
          'Core digital voice bridging and USRP client architecture developed by the DVSwitch team (N4IRS, N4IRR, and contributors).',
      },
      {
        title: 'AllStarLink (ASL3 / Asterisk)',
        description:
          'Repeater and node linking infrastructure (rpt, localplay/playback telemetry).',
      },
      {
        title: 'Caddy Web Server',
        description: 'Reverse proxy and automatic HTTPS management.',
      },
    ],
  },
  {
    heading: 'Design Inspiration & Compatibility',
    items: [
      {
        title: 'WxScripts',
        description:
          'Originally written by Randy Hammock (KC6HUR) and maintained by Chris (W0ANM).',
      },
      {
        title: 'AutoSky',
        description:
          'Polled NWS county/zone feeds via cron and played pre-recorded or TTS alert banners alongside tail messages.',
      },
      {
        title: 'AutoSkyWarn (ASW)',
        description:
          'Created by Steve Mahler (KF5VH) around 2017 for AllStar DIAL; a shell-script suite using Festival and SoX to monitor and announce 49 types of NWS warnings, watches, advisories, and special weather statements.',
      },
      {
        title: 'Allmon, Allmon2 & Allmon3',
        description:
          'Allmon (AllStar Monitor) was originally created by Tim Sawyer (WD6AWP) in the early 2010s during the ACID and Limey Linux era of AllStarLink, with Allmon3 primarily developed by Jason McCormick (N8EI).',
      },
      {
        title: 'Supermon',
        description:
          "Built directly on top of Allmon2's codebase; Supermon (and later Supermon2, maintained by Paul Aidukas / KN2R and Dave / KB4FXC) added administrative shortcuts, system status metrics, log viewers, and external links, becoming a standard dashboard for HamVoIP users.",
      },
      {
        title: 'Announcement Manager',
        description:
          'Created by James Carnathan (N5AD). Thank you for your hard work building Announcement Manager and adding multi-node support.',
      },
    ],
  },
  {
    heading: 'Public Data Feeds & TTS Engines',
    items: [
      {
        title: 'National Weather Service (NWS) API (api.weather.gov)',
        description: 'Weather alerts and gridpoint forecast data.',
      },
      {
        title: 'USGS Earthquake Hazards Program (earthquake.usgs.gov)',
        description: 'Seismic event feeds.',
      },
      {
        title: 'NIFC WFIGS (arcgis.com)',
        description: 'Active wildfire perimeter data.',
      },
      {
        title: 'Piper TTS & Kokoro TTS',
        description: 'Local neural text-to-speech synthesis engines.',
      },
    ],
  },
  {
    heading: 'Key Contributors to Radio over IP & Digital Voice',
    items: [
      {
        title: 'Jim Dixon (WB6NIL, SK)',
        description:
          'Creator of app_rpt for Asterisk and founder of AllStarLink, pioneering open-source VoIP repeater linking and DSP USB radio interfaces.',
      },
      {
        title: 'Jonathan Naylor (G4KLX)',
        description:
          'Creator of MMDVM (Multi-Mode Digital Voice Modem) and core open-source gateways across D-STAR, DMR, Yaesu System Fusion (YSF), P25, NXDN, and POCSAG.',
      },
      {
        title: 'David Cameron (VE7LTD)',
        description:
          'Inventor of IRLP (Internet Radio Linking Project), who pioneered Linux-based VoIP repeater linking in the late 1990s.',
      },
      {
        title: 'Steve Zingman (N4IRS) & Mike (N4IRR)',
        description:
          'Co-developers of the DVSwitch suite, bridging analog AllStarLink/USRP audio with modern digital voice networks.',
      },
      {
        title: 'Mark Spencer',
        description:
          "Original creator of the open-source Asterisk PBX platform that underpins AllStarLink's telephony and repeater architecture.",
      },
    ],
  },
];

const QUICK_INSTALL_CMD = `sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console
chmod +x install.sh
sudo ./install.sh --with-asl3 --with-caddy`;

export const AboutCreditsView: React.FC = () => {
  const [tab, setTab] = useState<'install' | 'credits' | 'license'>('install');
  const [docs, setDocs] = useState<CoreDocsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedItem, setCopiedItem] = useState<'cmd' | 'script' | null>(null);

  useEffect(() => {
    void apiRequest<CoreDocsPayload>('/api/core/docs')
      .then(setDocs)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load console documentation.'));
  }, []);

  const handleCopy = async (kind: 'cmd' | 'script', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedItem(kind);
      setTimeout(() => setCopiedItem(null), 1800);
    } catch {
      setError('Clipboard copy failed in this browser context.');
    }
  };

  const handleDownloadScript = () => {
    if (!docs?.installScriptText) return;
    const blob = new Blob([docs.installScriptText], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'install.sh';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Install Guide, Credits &amp; License
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            OverWatch Radio Console · Debian 13 Installer (<span className="font-mono">install.sh</span>,{' '}
            <span className="font-mono">INSTALL.md</span>) · GNU GPLv3
          </p>
        </div>

        <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('install')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'install'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Install &amp; How-To</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('credits')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'credits'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Credits</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('license')}
            className={`px-3 py-1.5 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              tab === 'license'
                ? 'bg-white dark:bg-[#1A2332] text-slate-900 dark:text-[#E6EDF3]'
                : 'text-slate-600 dark:text-[#8B98A9] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Scale className="w-3.5 h-3.5" />
            <span>GNU GPLv3</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      {tab === 'install' && (
        <div className="space-y-5">
          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  Debian 13 (Trixie) Quick Start
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8B98A9] mt-0.5">
                  Installs Node.js 22 LTS, OverWatch into <span className="font-mono">/opt/overwatch</span>, systemd service, optional AllStarLink 3, and Caddy HTTPS.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy('cmd', QUICK_INSTALL_CMD)}
                  className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-[#1E2736] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-50 dark:hover:bg-[#161D2A] flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedItem === 'cmd' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedItem === 'cmd' ? 'Copied' : 'Copy Command'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadScript}
                  disabled={!docs?.installScriptText}
                  className="px-2.5 py-1.5 text-xs font-medium rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download install.sh</span>
                </button>
              </div>
            </div>
            <pre className="bg-[#090C11] text-cyan-300 font-mono text-xs p-4 rounded-md overflow-x-auto leading-relaxed">
{`# 1. Clone from GitHub (https://github.com/shawpbx/OverWatch-Radio-Console)
sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console
chmod +x install.sh

# 2. Install Core Console + AllStarLink 3 (Debian 13) + Caddy LAN HTTPS
sudo ./install.sh --with-asl3 --with-caddy

# Or with a public domain (automatic Let's Encrypt HTTPS)
sudo ./install.sh --with-asl3 --domain radio.example.org`}
            </pre>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                How-To Guide (INSTALL.md)
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">INSTALL.md</span>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[45vh] overflow-y-auto leading-relaxed whitespace-pre-wrap">
              {docs ? docs.installGuideText : 'Loading INSTALL.md...'}
            </pre>
          </section>

          <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Automated Installer Script (install.sh)
              </span>
              <button
                type="button"
                onClick={() => docs?.installScriptText && void handleCopy('script', docs.installScriptText)}
                disabled={!docs?.installScriptText}
                className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-[#1E2736] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-50 dark:hover:bg-[#161D2A] flex items-center gap-1.5 cursor-pointer"
              >
                {copiedItem === 'script' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedItem === 'script' ? 'Copied Script' : 'Copy Script'}</span>
              </button>
            </div>
            <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[50vh] overflow-y-auto leading-relaxed whitespace-pre">
              {docs ? docs.installScriptText : 'Loading install.sh...'}
            </pre>
          </section>
        </div>
      )}

      {tab === 'credits' && (
        <div className="space-y-5">
          {CREDIT_SECTIONS.map((section) => (
            <section
              key={section.heading}
              className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] pb-2.5 border-b border-slate-200 dark:border-[#1E2736]">
                {section.heading}
              </h2>
              <ul className="divide-y divide-slate-100 dark:divide-[#171F2C]">
                {section.items.map((item) => (
                  <li key={item.title} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                      {item.title}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-[#9AA7B8] leading-relaxed">
                      {item.description}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {tab === 'license' && (
        <section className="border border-slate-200 dark:border-[#1E2736] bg-white dark:bg-[#10151E] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2736] flex items-center justify-between">
            <span className="text-xs font-mono font-semibold text-slate-900 dark:text-[#E6EDF3]">
              {docs?.licenseName || 'GNU General Public License v3.0 (GPL-3.0-or-later)'}
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-[#8B98A9]">LICENSE.md</span>
          </div>
          <pre className="bg-[#090C11] text-slate-200 font-mono text-xs p-5 overflow-x-auto max-h-[65vh] overflow-y-auto leading-relaxed whitespace-pre-wrap">
            {docs ? docs.licenseText : 'Loading LICENSE.md...'}
          </pre>
        </section>
      )}
    </div>
  );
};
