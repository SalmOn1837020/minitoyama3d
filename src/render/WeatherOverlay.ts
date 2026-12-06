export type WeatherMode = 'auto' | 'clear' | 'rain' | 'snow';
export type WeatherEffect = 'clear' | 'rain' | 'snow';

export interface LiveWeather {
  tempC: number;
  label: string;
  effect: WeatherEffect;
}

export function classifyWmoCode(code: number, snowfallCm: number, precipMm: number): {
  label: string;
  effect: WeatherEffect;
} {
  if (snowfallCm > 0 || (code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { label: '雪', effect: 'snow' };
  }
  if (precipMm > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) {
    return { label: code >= 95 ? '雷雨' : '雨', effect: 'rain' };
  }
  if (code === 0) return { label: '快晴', effect: 'clear' };
  if (code <= 2) return { label: '晴れ', effect: 'clear' };
  if (code === 3) return { label: '曇り', effect: 'clear' };
  if (code === 45 || code === 48) return { label: '霧', effect: 'clear' };
  return { label: '曇り', effect: 'clear' };
}

export async function fetchToyamaWeather(): Promise<LiveWeather | null> {
  try {
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=36.6953&longitude=137.2113&current=weather_code,temperature_2m,precipitation,snowfall&timezone=Asia/Tokyo';
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      current?: {
        weather_code?: number;
        temperature_2m?: number;
        precipitation?: number;
        snowfall?: number;
      };
    };
    const c = json.current;
    if (!c || typeof c.temperature_2m !== 'number') return null;
    const parsed = classifyWmoCode(c.weather_code ?? 0, c.snowfall ?? 0, c.precipitation ?? 0);
    return { tempC: c.temperature_2m, label: parsed.label, effect: parsed.effect };
  } catch {
    return null;
  }
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
}

export class WeatherOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private particles: Particle[] = [];
  private effect: WeatherEffect = 'clear';
  private isNight = false;
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private resize(): void {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect?.width ?? window.innerWidth));
    this.height = Math.max(1, Math.floor(rect?.height ?? window.innerHeight));
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    if (this.effect !== 'clear') this.seed();
  }

  private seed(): void {
    const count = this.effect === 'snow' ? 110 : 140;
    this.particles = Array.from({ length: count }, () => ({
      x: Math.random() * this.width,
      y: Math.random() * this.height,
      vx: this.effect === 'snow' ? (Math.random() - 0.5) * 24 : -55 - Math.random() * 25,
      vy: this.effect === 'snow' ? 36 + Math.random() * 44 : 420 + Math.random() * 220,
      size: this.effect === 'snow' ? 1.8 + Math.random() * 2.4 : 11 + Math.random() * 9,
      alpha: this.effect === 'snow' ? 0.55 + Math.random() * 0.35 : 0.25 + Math.random() * 0.25,
    }));
  }

  setState(effect: WeatherEffect, isNight: boolean): void {
    this.isNight = isNight;
    if (this.effect === effect) return;
    this.effect = effect;
    if (effect === 'clear' || this.reducedMotion) {
      this.particles = [];
      this.ctx?.clearRect(0, 0, this.width, this.height);
      return;
    }
    this.seed();
  }

  tick(dtSec: number): void {
    if (!this.ctx || this.effect === 'clear' || this.reducedMotion) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    if (this.effect === 'snow') {
      ctx.fillStyle = this.isNight ? '#e8f1ff' : '#ffffff';
      for (const p of this.particles) {
        p.x += (p.vx + Math.sin(p.y * 0.015) * 14) * dtSec;
        p.y += p.vy * dtSec;
        if (p.y > this.height) {
          p.y = -4;
          p.x = Math.random() * this.width;
        }
        if (p.x < 0) p.x = this.width;
        else if (p.x > this.width) p.x = 0;

        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.strokeStyle = this.isNight ? '#93c5fd' : '#475569';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const p of this.particles) {
        p.x += p.vx * dtSec;
        p.y += p.vy * dtSec;
        if (p.y > this.height) {
          p.y = -p.size;
          p.x = Math.random() * (this.width + 120);
        }
        if (p.x < -20) p.x = this.width + 20;
        ctx.globalAlpha = p.alpha;
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + p.vx * 0.025, p.y + p.size);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}
