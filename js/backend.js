/* ==========================================================================
   NASCAR · backend.js
   DOS decisiones, antes de que arranque nada más:

     1. A qué base de datos se habla, según dónde se abra la página.
     2. DE QUÉ EMPRESA es esta visita.

   Ninguna empresa está escrita a la fuerza: NASCAR es una más. La empresa
   se resuelve, en este orden:

     · ?empresa=empresa_pizzeria   → gana siempre, sirve para probar
     · el subdominio               → pizzeria.taseca.tech ⇒ empresa_pizzeria
     · EMPRESAS[subdominio]        → para los casos que no calcen con la regla
     · en este equipo (localhost)  → la de NASCAR.EMPRESA_POR_DEFECTO
     · dominio de pruebas          → EMPRESA_VITRINA, la que se enseña

   El panel de Taseca (taseca-admin.html) es la excepción: no es de ninguna
   empresa, así que no necesita nada de esto.

   La clave `apikey` es PÚBLICA: Supabase la reparte para que viaje en el
   navegador. No da acceso a nada por sí sola — quién puede ver y hacer qué
   lo siguen decidiendo el token de la sesión y los permisos de la base.
   La contraseña de la base NUNCA aparece aquí.
   ========================================================================== */

window.NASCAR = window.NASCAR || {};

(function () {
  'use strict';

  /* ---- Base en la nube --------------------------------------------------
     url     → https://<referencia-del-proyecto>.supabase.co/rest/v1
     apikey  → clave publicable del proyecto (sb_publishable_… o la anon)
     esquema → 'rest', el único esquema que publica la aplicación          */
  const NUBE = {
       url: 'https://wnbslnjdoupdoshipxbc.supabase.co/rest/v1',
   apikey: 'sb_publishable_RRRe21I2qDwyyA4Z0kRKKA_0khRdh6z',
    esquema: 'rest',
  };

  /* Qué empresa se muestra si la dirección no dice ninguna. Vacío a
     propósito: sin empresa la página lo dice en vez de suponer una. Cada
     negocio entra por su ruta (/nascar/panel) o por su subdominio. */
  const EMPRESA_VITRINA = '';

  /* ---- Subdominios con nombre propio ------------------------------------
     Sólo hace falta anotar aquí los que NO siguen la regla
     «subdominio → empresa_subdominio». Por ejemplo, si el código quedó
     largo al darla de alta:

       'pizzeria': 'empresa_pizzeria_del_parque',                          */
  const EMPRESAS = {
    // 'pizzeria': 'empresa_pizzeria_del_parque',
  };

  /* Subdominios que NO nombran una empresa, sino al sitio mismo. En
     restaurante.taseca.tech la empresa va en la ruta (/nascar/panel). */
  const RESERVADOS = ['www', 'taseca', 'admin', 'plataforma', 'app',
                      'restaurante', 'restaurantes', 'api', 'demo'];

  /* La resolución vive en una función aparte, con el host como parámetro,
     para poder comprobarla con cualquier dominio sin tener que publicarlo:
       NASCAR.Backend.empresaDe('pizzeria.taseca.tech')  →  'empresa_pizzeria' */
  function esDeEsteEquipo(host) {
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '' ||
      /^192\.168\./.test(host) ||
      /^10\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /\.local$/.test(host) ||
      /\.localhost$/.test(host)
    );
  }

  function subdominioDe(host) {
    // Una IP no tiene subdominios: 192.168.1.50 no es "la empresa 192"
    if (/^[0-9.]+$/.test(host) || host.indexOf(':') >= 0) return '';
    const partes = host.split('.');
    if (partes.length < 3) return '';
    if (/\.vercel\.app$/.test(host)) return '';
    const sub = partes[0];
    return RESERVADOS.indexOf(sub) >= 0 ? '' : sub;
  }

  /* Las páginas del negocio, tal como se escriben en la dirección. Las de
     Taseca no están aquí: no son de ninguna empresa. */
  const PAGINAS = { '': 'index.html', panel: 'empleados.html', mesa: 'mesa.html', cierre: 'cierre.html' };

  /* Tramos de ruta que son de la PLATAFORMA. Sin esto, /restaurantes se
     leería como «la empresa restaurantes» y la portada arrancaría creyendo
     ser un negocio que no existe. */
  const RUTAS_PLATAFORMA = ['taseca', 'restaurantes',
    /* /sede/<id> con subdominio propio (pizzeria.taseca.tech/sede/22): el
       enlace de domicilios de UNA sede, no una empresa llamada «sede». */
    'sede'];

  /* empresa_pizzeria_del_parque  ⇄  pizzeria-del-parque */
  function aRanura(codigo) {
    return String(codigo || '').replace(/^empresa_/, '').replace(/_/g, '-');
  }

  function aCodigo(ranura) {
    if (!ranura) return '';
    return EMPRESAS[ranura] || 'empresa_' + ranura.replace(/-/g, '_');
  }

  /* La empresa de la ruta. La forma oficial es /taseca/<empresa>/<página>:
       /taseca/pizzeria-del-parque/panel → pizzeria-del-parque
     /taseca a secas es el panel de la plataforma. La forma anterior
     (/nascar/panel) se sigue entendiendo, para no romper enlaces ni QR.
     Los nombres de página y de archivo no cuentan como empresa. */
  function ranuraDe(camino) {
    const partes = String(camino || '').split('/');
    let tramo = partes[1] || '';
    if (tramo === 'taseca') tramo = partes[2] || '';
    if (!tramo || tramo.indexOf('.') >= 0) return '';
    if (RUTAS_PLATAFORMA.indexOf(tramo) >= 0) return '';
    if (Object.prototype.hasOwnProperty.call(PAGINAS, tramo)) return '';
    return tramo.toLowerCase();
  }

  function empresaDe(host, busqueda, camino) {
    host = (host || '').toLowerCase();
    const pedida = new URLSearchParams(busqueda || '').get('empresa');
    if (pedida) return pedida;

    const ranura = ranuraDe(camino);
    if (ranura) return aCodigo(ranura);

    const sub = subdominioDe(host);
    if (sub) return aCodigo(sub);

    // En el equipo del negocio se trabaja con la empresa instalada
    if (esDeEsteEquipo(host)) return NASCAR.EMPRESA_POR_DEFECTO || '';

    return EMPRESA_VITRINA;
  }

  /* La dirección de una página PARA una empresa:
       rutaDe('panel')                        → /taseca/nascar/panel   (la de esta visita)
       rutaDe('panel', 'empresa_pizzeria')    → /taseca/pizzeria/panel
     Con subdominio propio la empresa ya va delante, así que no se repite. */
  function rutaDe(pagina, codigo) {
    const cod = codigo || NASCAR.BACKEND.empresa || '';
    const hoja = pagina === 'publico' ? '' : pagina;
    if (subdominioDe((location.hostname || '').toLowerCase()) && !codigo) {
      return '/' + hoja;
    }
    const ranura = aRanura(cod);
    return ranura ? '/taseca/' + ranura + (hoja ? '/' + hoja : '') : '/' + (hoja || '');
  }

  /* LAS PÁGINAS DE TRABAJO SON DE LA EMPRESA DEL USUARIO, NO DE LA DIRECCIÓN.
     Los datos ya salen de la sesión (remoto.js · codigoEmpresa), pero los
     enlaces que arma la página -el de domicilios de cada sede, los QR de
     las mesas, los del menú- salen de la dirección. Quien entraba al panel
     del demo con un usuario de otra empresa veía su empresa con enlaces
     del demo. Si no coinciden, se pasa a la dirección de su empresa (una
     vez: la ruta de la empresa manda sobre el subdominio, no hay vuelta). */
  const CLAVE_SESION = 'nascar.sesionUsuario.v1'; // la de store.js (K.sesionUsuario)

  function empresaDeLaSesion() {
    try {
      const s = JSON.parse(sessionStorage.getItem(CLAVE_SESION) || 'null');
      if (!s || !s.token) return '';
      return (s.scope === 'platform' ? s.empresaContext : s.empresaId) || '';
    } catch (e) {
      return '';
    }
  }

  function paginaDeTrabajo() {
    const p = (location.pathname || '').toLowerCase();
    if (/empleados\.html$|\/panel\/?$/.test(p)) return 'panel';
    if (/cierre\.html$|\/cierre\/?$/.test(p)) return 'cierre';
    return '';
  }

  function alinearConSesion() {
    if (esDeEsteEquipo((location.hostname || '').toLowerCase())) return false;
    const pagina = paginaDeTrabajo();
    const propia = empresaDeLaSesion();
    const actual = (NASCAR.BACKEND && NASCAR.BACKEND.empresa) || '';
    if (!pagina || !propia || !actual || propia === actual) return false;
    if (aCodigo(aRanura(propia)) !== propia) return false; // sin dirección que le corresponda
    const busqueda = new URLSearchParams(location.search);
    busqueda.delete('empresa'); // ?empresa= manda sobre la ruta: volvería a la otra
    const q = busqueda.toString();
    location.replace(rutaDe(pagina, propia) + (q ? '?' + q : '') + location.hash);
    return true;
  }

  NASCAR.Backend = {
    alinearConSesion: alinearConSesion,
    empresaDe: empresaDe, subdominioDe: subdominioDe, esDeEsteEquipo: esDeEsteEquipo,
    ranuraDe: ranuraDe, aRanura: aRanura, aCodigo: aCodigo, PAGINAS: PAGINAS,
    /* La nube, suelta. La portada de la plataforma (restaurantes.html) lista
       las empresas y no es de ninguna, así que nunca entra por la rama que
       llena NASCAR.BACKEND: necesita leerla por su cuenta. Son los mismos
       datos públicos de siempre; la clave ya viaja en este archivo. */
    NUBE: NUBE,
  };
  NASCAR.rutaDe = rutaDe;

  /* Los enlaces del HTML siguen escritos como archivos (empleados.html) para
     que el archivo de un solo fichero se pueda seguir generando. Aquí se
     traducen a la dirección con empresa, ya en el navegador. */
  function traducirEnlaces() {
    const deArchivo = { 'index.html': 'publico', 'empleados.html': 'panel',
                        'mesa.html': 'mesa', 'cierre.html': 'cierre' };
    document.querySelectorAll('a[href]').forEach(function (a) {
      const href = a.getAttribute('href');
      const m = /^([a-z-]+\.html)(\?.*)?$/i.exec(href || '');
      if (!m) return;
      if (m[1] === 'taseca-admin.html') {
        a.setAttribute('href', '/taseca' + (m[2] || ''));
        return;
      }
      const pagina = deArchivo[m[1].toLowerCase()];
      if (!pagina) return;
      a.setAttribute('href', rutaDe(pagina) + (m[2] || ''));
    });
  }

  /* Atajo: /nascar#cocina lleva al panel, no al portal del cliente. Son las
     secciones de trabajo; «carta» y «dia» quedan fuera a propósito, porque
     el portal ya usa esos anclajes para su propio contenido. */
  const SECCIONES_PANEL = [
    'mesero', 'pedidos', 'cocina', 'entregas', 'ventas', 'caja', 'informe',
    'gastos', 'stock', 'entradas', 'cierre', 'inventario', 'unidades',
    'usuarios', 'config', 'ajustes',
    /* «pagos» ya no es una sección —se fundió con «caja»—, pero sigue en la
       lista a propósito: un enlace viejo tiene que llegar al panel para que
       éste lo redirija, no quedarse en el portal del cliente. */
    'pagos',
  ];

  function alPanelSiPidenUnaSeccion(empresa) {
    if (!empresa) return false;
    if (/(empleados|taseca-admin|mesa|cierre|restaurantes)\.html$/i.test(location.pathname)) return false;
    if (/\/(panel|cierre|mesa)$/i.test(location.pathname)) return false;
    const seccion = (location.hash || '').replace('#', '').toLowerCase();
    if (SECCIONES_PANEL.indexOf(seccion) < 0) return false;
    location.replace(rutaDe('panel') + location.search + '#' + seccion);
    return true;
  }

  const host = (location.hostname || '').toLowerCase();
  const enEsteEquipo = esDeEsteEquipo(host);
  const empresa = empresaDe(host, location.search, location.pathname);

  if (!enEsteEquipo && NUBE.url) {
    NASCAR.BACKEND = Object.assign({}, NASCAR.BACKEND, NUBE, { empresa: empresa });
  } else if (!enEsteEquipo) {
    /* Publicada en internet pero todavía sin base en la nube: se avisa en vez
       de intentar una conexión que no existe (el puerto 3000 de un dominio
       público no lleva a ninguna parte). */
    NASCAR.BACKEND = Object.assign({}, NASCAR.BACKEND, { modo: 'local', sinNube: true });
  } else if (empresa) {
    NASCAR.BACKEND = Object.assign({}, NASCAR.BACKEND, { empresa: empresa });
  }

  /* Lo que sigue vale en los tres casos: el atajo a una sección y la
     traducción de los enlaces del HTML a direcciones con empresa. */
  if (alPanelSiPidenUnaSeccion(empresa)) return;
  if (alinearConSesion()) return;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', traducirEnlaces);
  } else {
    traducirEnlaces();
  }
})();
