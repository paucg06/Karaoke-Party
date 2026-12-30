/**
 * EternoDev PartyBackdrop — HitSing Floating Circles & Rings Edition
 * Flat dark violet backdrop with floating cartoon dots and soft rings.
 */

const DOT_COLORS = ['#a855f7', '#c084fc', '#e879f9', '#7c3aed', '#9333ea', '#d8b4fe', '#38bdf8', '#f472b6'];

export function mountPartyLinesBackdrop(canvas) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext('2d');
  let rafId = 0;

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener('resize', resize);

  const particles = Array.from({ length: 52 }, (_, i) => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * window.innerHeight,
    radius: 5 + Math.random() * 16,
    isRing: i % 3 === 0,
    ringWidth: 2.5 + Math.random() * 2.5,
    speedY: -(0.35 + Math.random() * 0.85),
    swayAmp: 0.25 + Math.random() * 0.65,
    swaySpeed: 0.008 + Math.random() * 0.015,
    phase: Math.random() * Math.PI * 2,
    color: DOT_COLORS[i % DOT_COLORS.length],
    alpha: 0.26 + Math.random() * 0.42
  }));

  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      p.phase += p.swaySpeed;
      p.y += p.speedY;
      p.x += Math.sin(p.phase) * p.swayAmp;

      if (p.y < -p.radius * 2 - 10) {
        p.y = canvas.height + p.radius * 2 + 10;
        p.x = Math.random() * canvas.width;
      }
      if (p.x < -40) p.x = canvas.width + 40;
      if (p.x > canvas.width + 40) p.x = -40;

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      if (p.isRing) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.ringWidth;
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.fill();
      }
      ctx.restore();
    }
    rafId = requestAnimationFrame(draw);
  };

  rafId = requestAnimationFrame(draw);

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
  };
}
