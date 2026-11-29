/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — DAILY BRIEFING
   Orchestrates a single real-data Stark briefing: local time, live host
   CPU/RAM/disk telemetry, active HUD directives, pending reminders/tasks,
   recent long-term memory facts, and optional real weather via Open-Meteo
   (using safeFetch — never invents data if offline or unconfigured).
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { getHostTelemetry } from '../lib/host-telemetry.js';
import { listDirectives } from '../lib/directives.js';
import { pendingJobs } from '../lib/scheduler.js';
import { humanTime, humanRecurrence } from '../lib/schedule-time.js';
import { recentFacts } from '../memory/store.js';
import { loadSettings } from '../lib/settings.js';
import { safeFetch } from '../lib/safe-fetch.js';

const WMO_LABELS = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Dense drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow',
  75: 'Heavy snow', 80: 'Rain showers', 95: 'Thunderstorm'
};

export async function fetchWeatherForCity(city, { fetchImpl = safeFetch } = {}) {
  const clean = String(city || '').trim();
  if (!clean) return null;
  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(clean)}&count=1&language=en&format=json`;
    const geoRes = await fetchImpl(geoUrl, { timeoutMs: 5000 });
    if (!geoRes.ok) return null;
    const geo = await geoRes.json();
    const loc = geo?.results?.[0];
    if (!loc) return null;

    const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`;
    const wxRes = await fetchImpl(wxUrl, { timeoutMs: 5000 });
    if (!wxRes.ok) return null;
    const wx = await wxRes.json();
    const cur = wx?.current;
    if (!cur) return null;

    const desc = WMO_LABELS[cur.weather_code] || `Condition code ${cur.weather_code}`;
    return {
      location: `${loc.name}${loc.country ? `, ${loc.country}` : ''}`,
      tempC: cur.temperature_2m,
      feelsLikeC: cur.apparent_temperature,
      windKmh: cur.wind_speed_10m,
      condition: desc
    };
  } catch {
    return null;
  }
}

export async function buildDailyBriefing({ city = '', fetchImpl = safeFetch } = {}) {
  const now = new Date();
  const telemetry = getHostTelemetry();
  const activeDirectives = listDirectives({ includeCompleted: false });
  const pending = pendingJobs();
  const facts = recentFacts(5);
  const settings = loadSettings();
  const targetCity = String(city || settings.briefingLocation || '').trim();
  const weather = targetCity ? await fetchWeatherForCity(targetCity, { fetchImpl }) : null;

  const lines = [];
  lines.push(`## Daily Briefing — ${now.toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`);

  if (weather) {
    lines.push(`**Weather (${weather.location}):** ${weather.tempC}°C (feels like ${weather.feelsLikeC}°C), ${weather.condition}, wind ${weather.windKmh} km/h`);
  } else if (targetCity) {
    lines.push(`**Weather (${targetCity}):** Unavailable (offline or lookup failed)`);
  }

  const sysParts = [];
  if (telemetry.cpu.percent !== null) sysParts.push(`CPU ${telemetry.cpu.percent}%`);
  if (telemetry.memory.percent !== null) sysParts.push(`RAM ${telemetry.memory.percent}% (${telemetry.memory.usedGB}/${telemetry.memory.totalGB} GB)`);
  if (telemetry.disk) sysParts.push(`Disk ${telemetry.disk.percent}% (${telemetry.disk.freeGB} GB free)`);
  lines.push(`**System Health:** ${sysParts.join(' · ') || 'Telemetry online'}`);

  if (pending.length) {
    lines.push(`**Upcoming Schedule (${pending.length}):**`);
    for (const job of pending.slice(0, 6)) {
      const rec = job.recurrence ? ` [${humanRecurrence(job.recurrence)}]` : '';
      lines.push(`- ${humanTime(new Date(job.at))}${rec}: ${job.text}`);
    }
  } else {
    lines.push('**Upcoming Schedule:** Clear — nothing pending.');
  }

  if (activeDirectives.length) {
    lines.push(`**Active Directives (${activeDirectives.length}):**`);
    for (const d of activeDirectives.slice(0, 6)) {
      lines.push(`- ${d.priority === 'high' ? '[HIGH] ' : ''}${d.text}`);
    }
  } else {
    lines.push('**Active Directives:** None active.');
  }

  if (facts.length) {
    lines.push(`**Recent Memory Notes (${facts.length}):** ${facts.map(f => `${f.key}: ${f.value}`).join(' | ')}`);
  }

  return lines.join('\n');
}

export default {
  name: 'daily_briefing',
  description: 'Generates a live Stark Daily Briefing combining current time, system CPU/RAM/disk health, active directives, pending schedule, recent memories, and optional live weather for a city.',
  parameters: {
    type: 'object',
    properties: {
      city: { type: 'string', description: 'Optional city name for live weather (defaults to saved Settings briefingLocation if configured)' }
    }
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.READ_SYSTEM, PERMISSION.SCHEDULE_READ, PERMISSION.MEMORY_READ, PERMISSION.NETWORK_FETCH],
  confirmation: CONFIRMATION.NONE,
  schedulable: true,

  async execute(args) {
    return buildDailyBriefing({ city: args.city || '' });
  }
};
