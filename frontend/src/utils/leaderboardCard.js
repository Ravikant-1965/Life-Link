/**
 * leaderboardCard.js — Generates a clean, privacy-safe PNG Winner Leaderboard Card
 * containing ONLY Room Title, Room Code, Date, Ranks, Member Display Names, and Scores.
 */

function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

export async function generateLeaderboardCardBlob(room) {
    const members = Array.isArray(room?.members) ? room.members.slice(0, 10) : [];
    const width = 920;
    const headerHeight = 250;
    const rowHeight = 62;
    const footerHeight = 74;
    const height = headerHeight + Math.max(1, members.length) * rowHeight + footerHeight;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // Background gradient
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#0f172a');
    bgGrad.addColorStop(0.55, '#0c2d48');
    bgGrad.addColorStop(1, '#018ABE');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle decorative accent circles
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.beginPath();
    ctx.arc(width - 90, 80, 140, 0, Math.PI * 2);
    ctx.fill();

    // Brand Pill
    drawRoundedRect(ctx, 48, 36, 210, 34, 17);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fill();
    ctx.fillStyle = '#bae6fd';
    ctx.font = 'bold 14px system-ui, -apple-system, sans-serif';
    ctx.fillText('LIFE-LINK HEALTH ROOM', 68, 58);

    // Room Title & Meta
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
    ctx.fillText(String(room?.title || 'Health Challenge Room').slice(0, 34), 48, 112);

    const dateStr = room?.completedAt
        ? new Date(room.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        : new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 16px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Room ${room?.roomCode || ''}  •  ${members.length} Player(s)  •  ${dateStr}`, 48, 144);

    // Winner Banner inside card
    const winners = members.filter((m) => m.rank === 1);
    const winnerNames = winners.map((w) => w.name).join(' & ') || 'Winner';
    const topScore = winners[0]?.totalScore ?? 0;

    drawRoundedRect(ctx, 48, 166, width - 96, 66, 14);
    ctx.fillStyle = 'rgba(254, 243, 199, 0.96)';
    ctx.fill();
    ctx.fillStyle = '#92400e';
    ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(winners.length > 1 ? 'CO-WINNERS' : 'HEALTH CHALLENGE WINNER', 70, 190);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${winnerNames.slice(0, 28)} — ${topScore} / 100`, 70, 218);

    // Leaderboard Rows
    let y = headerHeight;
    members.forEach((m, idx) => {
        const isFirst = m.rank === 1;
        drawRoundedRect(ctx, 48, y, width - 96, rowHeight - 10, 12);
        ctx.fillStyle = isFirst ? 'rgba(255, 255, 255, 0.98)' : 'rgba(255, 255, 255, 0.9)';
        ctx.fill();

        const rankLabel = m.rank === 1 ? '#1' : m.rank === 2 ? '#2' : m.rank === 3 ? '#3' : `#${m.rank || idx + 1}`;
        ctx.fillStyle = isFirst ? '#b45309' : '#018ABE';
        ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
        ctx.fillText(rankLabel, 72, y + 33);

        ctx.fillStyle = '#0f172a';
        ctx.font = '600 19px system-ui, -apple-system, sans-serif';
        const displayName = `${m.name}${m.isSelf ? ' (You)' : ''}`.slice(0, 32);
        ctx.fillText(displayName, 134, y + 33);

        // Score Pill
        const scoreText = `${m.totalScore ?? 0} / 100`;
        drawRoundedRect(ctx, width - 190, y + 10, 120, 32, 16);
        ctx.fillStyle = isFirst ? '#018ABE' : '#0f172a';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(scoreText, width - 130, y + 31);
        ctx.textAlign = 'left';

        y += rowHeight;
    });

    // Privacy footer
    ctx.fillStyle = 'rgba(226, 232, 240, 0.82)';
    ctx.font = '500 13px system-ui, -apple-system, sans-serif';
    ctx.fillText('Privacy-safe summary: Personal medical records, allergies, and reports remain strictly private.', 48, height - 28);

    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Unable to generate PNG image card.'));
        }, 'image/png');
    });
}

export async function shareOrDownloadLeaderboardCard(room) {
    const blob = await generateLeaderboardCardBlob(room);
    const fileName = `lifelink-health-room-${(room?.roomCode || 'results').toLowerCase()}.png`;
    const file = new File([blob], fileName, { type: 'image/png' });

    if (typeof navigator !== 'undefined' && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({
                files: [file],
                title: `${room?.title || 'Life-Link Health Room'} Leaderboard`
            });
            return 'shared';
        } catch (err) {
            if (err?.name === 'AbortError') return 'cancelled';
        }
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return 'downloaded';
}
