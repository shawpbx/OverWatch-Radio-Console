import React, { useEffect, useState } from 'react';
import { BookOpen, Scale } from 'lucide-react';
import { apiRequest } from '../api';

interface CoreDocsPayload {
  licenseName: string;
  licenseText: string;
  creditsText: string;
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

export const AboutCreditsView: React.FC = () => {
  const [tab, setTab] = useState<'credits' | 'license'>('credits');
  const [docs, setDocs] = useState<CoreDocsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<CoreDocsPayload>('/api/core/docs')
      .then(setDocs)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load LICENSE.md.'));
  }, []);

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#1E2736]">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3]">
            Credits & License
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#8B98A9]">
            OverWatch Radio Console · GNU General Public License v3.0 (GPL-3.0-or-later) · Source files{' '}
            <span className="font-mono">CREDITS.md</span> &amp; <span className="font-mono">LICENSE.md</span>
          </p>
        </div>

        <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#1E2736] rounded-md shrink-0">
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
            <span>Credits (CREDITS.md)</span>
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
            <span>GNU GPLv3 (LICENSE.md)</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-400">
          {error}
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
