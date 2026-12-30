/**
 * EternoDev PartyBackdrop — HitSing Floating Circles & Rings Edition
 * Flat dark violet backdrop with floating cartoon dots and rings (1.5x larger with varied sizes).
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

  const particles = Array.from({ length: 48 }, (_, i) => {
    // 1.5x larger overall, with a few extra-large accent circles
    const isAccentLarge = i % 7 === 0;
    const radius = isAccentLarge
      ? (24 + Math.random() * 14)
      : (7.5 + Math.random() * 16.5);

    return {
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      radius,
      isRing: i % 3 === 0,
      ringWidth: isAccentLarge ? 4 : (2.5 + Math.random() * 2.5),
      speedY: -(0.3 + Math.random() * 0.75),
      swayAmp: 0.25 + Math.random() * 0.65,
      swaySpeed: 0.008 + Math.random() * 0.015,
      phase: Math.random() * Math.PI * 2,
      color: DOT_COLORS[i % DOT_COLORS.length],
      alpha: isAccentLarge ? (0.18 + Math.random() * 0.22) : (0.26 + Math.random() * 0.4)
    };
  });

  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      p.phase += p.swaySpeed;
      p.y += p.speedY;
      p.x += Math.sin(p.phase) * p.swayAmp;

      if (p.y < -p.radius * 2 - 12) {
        p.y = canvas.height + p.radius * 2 + 12;
        p.x = Math.random() * canvas.width;
      }
      if (p.x < -50) p.x = canvas.width + 50;
      if (p.x > canvas.width + 50) p.x = -50;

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
