/* Delegación de eventos: reemplaza los manejadores en línea (onclick=, onchange=, oninput=, onsubmit=).
   Un elemento declara qué hacer con atributos data-*:
     data-accion="…"            al hacer clic
     data-al-cambiar="…"        al cambiar (change)
     data-al-escribir="…"       al escribir (input)
     data-al-enviar="…"         al enviar un formulario (se llama a preventDefault antes)
   Los argumentos viajan en otros data-* del mismo elemento (elemento.dataset).
   Cada archivo registra sus acciones al cargar con window.registrarAccion(nombre, (elemento, evento) => ...). */
(function () {
    const acciones = new Map();

    // Registra una acción; un nombre repetido es un error de programación.
    window.registrarAccion = function (nombre, fn) {
        if (typeof nombre !== 'string' || !nombre) throw new Error('Nombre de acción inválido');
        if (typeof fn !== 'function') throw new Error('La acción debe ser una función: ' + nombre);
        if (acciones.has(nombre)) throw new Error('Acción repetida: ' + nombre);
        acciones.set(nombre, fn);
    };

    // Nombres registrados (para las pruebas).
    window.accionesRegistradas = function () {
        return Array.from(acciones.keys());
    };

    function ejecutar(elemento, atributo, evento) {
        const nombre = elemento.getAttribute(atributo);
        const fn = acciones.get(nombre);
        if (!fn) {
            console.error('Acción no registrada: ' + nombre);
            return;
        }
        try {
            const resultado = fn(elemento, evento);
            // Una acción asíncrona que falla no debe quedar como promesa rechazada sin atender
            if (resultado && typeof resultado.catch === 'function') resultado.catch(err => console.error(err));
        } catch (err) {
            console.error(err);
        }
    }

    // Recorre el elemento del evento y sus ancestros con el atributo (igual que burbujeaba un manejador en línea).
    function despachar(evento, atributo, selector) {
        const origen = evento.target;
        if (!origen || typeof origen.closest !== 'function') return;
        // Un clic sobre un control deshabilitado (o dentro de uno) no llega a ninguna acción, como en el navegador.
        if (evento.type === 'click' && origen.closest(':disabled')) return;
        // Se reúne la lista antes de ejecutar: una acción que vuelve a dibujar no corta a las de los ancestros.
        const elementos = [];
        for (let el = origen.closest(selector); el; el = el.parentElement ? el.parentElement.closest(selector) : null) {
            elementos.push(el);
        }
        elementos.forEach(el => ejecutar(el, atributo, evento));
    }

    document.addEventListener('click', e => despachar(e, 'data-accion', '[data-accion]'));
    document.addEventListener('change', e => despachar(e, 'data-al-cambiar', '[data-al-cambiar]'));
    document.addEventListener('input', e => despachar(e, 'data-al-escribir', '[data-al-escribir]'));
    document.addEventListener('submit', e => {
        const origen = e.target;
        if (!origen || typeof origen.closest !== 'function') return;
        const form = origen.closest('form[data-al-enviar]');
        if (!form) return;
        e.preventDefault();
        ejecutar(form, 'data-al-enviar', e);
    });

    // Registra acciones que solo llaman a la función global del mismo nombre, sin argumentos.
    window.registrarAccionesSimples = function (nombres) {
        nombres.forEach(nombre => window.registrarAccion(nombre, () => {
            if (typeof window[nombre] !== 'function') {
                console.error('La función de la acción no existe: ' + nombre);
                return;
            }
            window[nombre]();
        }));
    };

    // Acciones de uso general (barra lateral, selector móvil y otros).
    window.registrarAccion('switchTab', el => window.switchTab(el.dataset.tab));
    window.registrarAccion('switchTabDesdeSelect', el => window.switchTab(el.value));
})();
