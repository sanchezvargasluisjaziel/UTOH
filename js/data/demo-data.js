/* Datos de demostración (empresas, cuotas, importaciones). */

window.DEMO_COMPANIES = [
    {
        id: "c1",
        name: "FrioMax S.A.",
        rtn: "0801-1990-100001",
        legalRep: "Ing. Marta Elena Rivera",
        email: "contacto@friomax.demo",
        phone: "+504 2550-1001",
        address: "Blvd. del Norte, San Pedro Sula, Cortés",
        status: "activa",
        createdAt: "2026-01-05T09:00:00.000Z"
    },
    {
        id: "c2",
        name: "EcoGas Honduras",
        rtn: "0501-1995-200002",
        legalRep: "Lic. Carlos Andrés Mejía",
        email: "info@ecogas.demo",
        phone: "+504 2220-2002",
        address: "Col. Palmira, Tegucigalpa, Francisco Morazán",
        status: "activa",
        createdAt: "2026-01-05T09:00:00.000Z",
        assignments: [{ module: "2", substance: "R-600a (Isobutano)" }, { module: "2", substance: "R-290 (Propano licuado)" }]
    },
    {
        id: "c3",
        name: "ClimaCorp Equipos S.A.",
        rtn: "0801-2001-300003",
        legalRep: "Ing. Sofía Alejandra Torres",
        email: "ventas@climacorp.demo",
        phone: "+504 2441-3003",
        address: "Barrio Las Acacias, La Ceiba, Atlántida",
        status: "activa",
        createdAt: "2026-01-05T09:00:00.000Z",
        assignments: [{ module: "3", substance: "Equipos de aire acondicionado tipo Split System" }]
    }
];

window.DEMO_QUOTAS = [
    { id: "q1", company: "FrioMax S.A.", substance: "R-22", limit: 500, year: 2026 },
    { id: "q2", company: "FrioMax S.A.", substance: "R-410A", limit: 800, year: 2026 },
    { id: "q3", company: "FrioMax S.A.", substance: "R-134a", limit: 450, year: 2026 }
];

window.DEMO_IMPORTS = [
    { id: "imp1", module: "1", company: "FrioMax S.A.", type: "R-22", tariff: "2903.71.00.00", qty: 120, orderDate: "2026-11-15", arrivalDate: "2026-12-04", fiscalYear: 2026, trackingNumber: "UTOH-2026-M1-849201", authCode: "9F8A-44B1-C092-UTOH-7731", registeredBy: "Admin 1 (Sistema)", registeredAt: "2026-11-15T10:30:00", deliveredToAdmin: true, deliveredToCompany: true },
    { id: "imp2", module: "1", company: "FrioMax S.A.", type: "R-410A", tariff: "3827.63.00.00", qty: 300, orderDate: "2026-12-28", arrivalDate: "2027-01-11", fiscalYear: 2026, trackingNumber: "UTOH-2026-M1-592044", authCode: "3D7E-91A0-B842-UTOH-1109", registeredBy: "Admin 2 (Aduana)", registeredAt: "2026-12-28T14:15:00", deliveredToAdmin: true, deliveredToCompany: true },
    { id: "imp3", module: "2", company: "EcoGas Honduras", type: "R-600a (Isobutano)", tariff: "2901.10.00.00", qty: 45, orderDate: "2026-05-10", arrivalDate: "2026-05-28", fiscalYear: 2026, trackingNumber: "UTOH-2026-M2-310982", authCode: "7C1B-28F4-E650-UTOH-4920", registeredBy: "Admin 1 (Sistema)", registeredAt: "2026-05-10T09:05:00", deliveredToAdmin: true, deliveredToCompany: true },
    { id: "imp4", module: "3", company: "ClimaCorp Equipos S.A.", type: "Equipos de aire acondicionado tipo Split System", productDescription: "Minisplit Inverter 18,000 BTU", contained: "R-410A", regStatus: "Regulado (Protocolo Montreal)", tariff: "8415.10.00.00", qty: 150, orderDate: "2026-06-20", arrivalDate: "2026-07-05", fiscalYear: 2026, trackingNumber: "UTOH-2026-M3-774190", authCode: "6A9D-53C2-F118-UTOH-8834", registeredBy: "Admin 3 (Auditor)", registeredAt: "2026-06-20T16:40:00", deliveredToAdmin: true, deliveredToCompany: true }
];

// Formulario oficial y documentos ficticios de algunas importaciones. imp2 queda sin formulario a propósito:
// así se ve una solicitud anterior al formulario. La suma de los envases es igual a la cantidad en TM.
(function () {
    const doc = (id, tipo, nombre, tamano, creadoEn) => ({ id, tipo, nombre, mime: 'application/pdf', tamano, creadoEn });
    const completar = (id, form, adjuntos) => Object.assign(window.DEMO_IMPORTS.find(i => i.id === id), { form, adjuntos });
    completar('imp1', {
        personaAutorizada: 'Persona Ficticia Uno', dniAutorizada: '0000-0000-00001',
        sustancia: { tipo: 'pura', codigoAshrae: 'R-22', nombreQuimico: 'Clorodifluorometano', nombreComercial: 'R-22', tipoUso: 'Refrigeración', fabricante: 'Fabricante Ficticio A', paisFabricacion: 'China' },
        envases: [
            { tipo: 'cilindro', descripcion: null, cantidad: 5000, pesoKg: 13.6 },
            { tipo: 'otro', descripcion: 'Isotanque', cantidad: 2, pesoKg: 20000 },
            { tipo: 'lata', descripcion: null, cantidad: 15000, pesoKg: 0.8 }
        ],
        paisProcedencia: 'Panamá',
        proveedor: { nombre: 'Proveedor Ficticio Uno', direccion: 'Zona Libre de Colón, Panamá', correo: 'ventas@proveedor-uno.demo', factura: 'PF-2026-0101' },
        transporte: { medio: 'maritimo', puertoEmbarque: 'Colón' },
        ingreso: { aduanaIngreso: 'Puerto Cortés', aduanaAforo: 'La Mesa', almacenFiscal: 'Almacén Fiscal Ficticio', agenciaAduanera: 'Agencia Aduanera Ficticia', transitoInterno: true, destinoFinal: 'San Pedro Sula, Cortés' }
    }, [
        doc('doc_demo1', 'factura', 'proforma-0101.pdf', 184320, '2026-11-15T10:30:00.000Z'),
        doc('doc_demo2', 'ficha', 'ficha-seguridad-r22.pdf', 412672, '2026-11-15T10:30:00.000Z')
    ]);
    completar('imp3', {
        personaAutorizada: 'Persona Ficticia Dos', dniAutorizada: '0000-0000-00002',
        sustancia: { tipo: 'pura', codigoAshrae: 'R-600a', nombreQuimico: 'Isobutano', nombreComercial: 'R-600a (Isobutano)', tipoUso: 'Refrigeración', fabricante: 'Fabricante Ficticio B', paisFabricacion: 'México' },
        envases: [
            { tipo: 'cilindro', descripcion: null, cantidad: 5000, pesoKg: 6.8 },
            { tipo: 'lata', descripcion: null, cantidad: 13750, pesoKg: 0.8 }
        ],
        paisProcedencia: 'México',
        proveedor: { nombre: 'Proveedor Ficticio Dos', direccion: 'Monterrey, Nuevo León, México', correo: 'ventas@proveedor-dos.demo', factura: 'F-55821' },
        transporte: { medio: 'terrestre', puertoEmbarque: 'Ciudad Hidalgo' },
        ingreso: { aduanaIngreso: 'Agua Caliente', aduanaAforo: 'Agua Caliente', almacenFiscal: null, agenciaAduanera: 'Agencia Aduanera Ficticia', transitoInterno: false, destinoFinal: null }
    }, [doc('doc_demo3', 'factura', 'factura-55821.pdf', 96256, '2026-05-10T09:05:00.000Z')]);
    completar('imp4', {
        personaAutorizada: 'Persona Ficticia Tres', dniAutorizada: '0000-0000-00003',
        sustancia: null, envases: null,
        paisProcedencia: 'Corea del Sur',
        proveedor: { nombre: 'Proveedor Ficticio Tres', direccion: 'Busan, Corea del Sur', correo: 'ventas@proveedor-tres.demo', factura: 'INV-7781' },
        transporte: { medio: 'maritimo', puertoEmbarque: 'Busan' },
        ingreso: { aduanaIngreso: 'Puerto Cortés', aduanaAforo: 'Puerto Cortés', almacenFiscal: null, agenciaAduanera: 'Agencia Aduanera Ficticia', transitoInterno: false, destinoFinal: null }
    }, [
        doc('doc_demo4', 'factura', 'factura-7781.pdf', 143360, '2026-06-20T16:40:00.000Z'),
        doc('doc_demo5', 'ficha', 'ficha-tecnica-minisplit.pdf', 225280, '2026-06-20T16:40:00.000Z'),
        doc('doc_demo6', 'taller', 'constancia-taller.pdf', 88064, '2026-06-20T16:40:00.000Z')
    ]);
})();
