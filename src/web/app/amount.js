export function formatAmount(value, token) {
    const raw = String(value ?? '');
    if (!/^\d+$/.test(raw))
        return { text: 'Unavailable', title: '' };
    const title = '';
    if (!token || !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255 || !/^[a-zA-Z0-9._-]{1,16}$/.test(token.symbol || ''))
        return { text: 'Unavailable', title };
    const n = BigInt(raw), scale = 10n ** BigInt(token.decimals);
    const whole = (n / scale).toLocaleString('en-US');
    const fraction = (n % scale).toString().padStart(token.decimals, '0').slice(0, 6).replace(/0+$/, '');
    const dust = n > 0n && n / scale === 0n && !fraction;
    return { text: (dust ? '<0.000001' : whole + (fraction ? '.' + fraction : '')) + ' ' + token.symbol, title };
}
