/** Tailwind 3: mismas utilidades que la versión del CDN que se usaba antes. */
module.exports = {
    content: ['./index.html', './verificar.html', './js/**/*.js'],
    // js/core/app.js arma bg-${color}-600 y hover:bg-${color}-700 con tres colores.
    safelist: [
        'bg-emerald-600', 'bg-purple-600', 'bg-indigo-600',
        'hover:bg-emerald-700', 'hover:bg-purple-700', 'hover:bg-indigo-700',
    ],
    theme: { extend: {} },
    plugins: [],
};
