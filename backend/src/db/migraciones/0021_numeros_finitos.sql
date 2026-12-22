-- Auditoría de seguridad de la base (3/5): TCO₂eq, PCG y límites son números finitos y coherentes.

-- ─── Números finitos en TCO₂eq, PCG y límite TCO₂eq ─────────────────────────────────────────
-- En numeric, NaN es mayor que todo (Infinity incluido): 'NaN' > 0 es verdadero y 'NaN' < 0 falso,
-- así que los CHECK de signo lo dejaban pasar y un saldo NaN apagaba la validación de la cuota.
-- x < 'Infinity' excluye a la vez NaN y +Infinity. Se crean not valid y se validan aparte: si una
-- validación fallara por datos viejos, bastaría quitar su línea y la restricción seguiría
-- aplicándose a las filas nuevas.
alter table utoh.importaciones
  add constraint importaciones_tco2_finito check (tco2 is null or (tco2 >= 0 and tco2 < 'Infinity')) not valid,
  add constraint importaciones_pcg_aplicado_finito check (pcg_aplicado is null or pcg_aplicado < 'Infinity') not valid,
  -- El TCO₂eq aprobado es exactamente cantidad × PCG aplicado, como lo calcula la API; las filas del
  -- respaldo traen el valor histórico y quedan fuera.
  add constraint importaciones_tco2_coherente
    check (importada or tco2 is null or pcg_aplicado is null or tco2 = cantidad * pcg_aplicado) not valid;
alter table utoh.sustancias
  add constraint sustancias_pcg_finito check (pcg is null or pcg < 'Infinity') not valid;
alter table utoh.cuotas
  add constraint cuotas_limite_tco2_finito check (limite_tco2 is null or limite_tco2 < 'Infinity') not valid;
alter table utoh.importaciones validate constraint importaciones_tco2_finito;
alter table utoh.importaciones validate constraint importaciones_pcg_aplicado_finito;
alter table utoh.importaciones validate constraint importaciones_tco2_coherente;
alter table utoh.sustancias validate constraint sustancias_pcg_finito;
alter table utoh.cuotas validate constraint cuotas_limite_tco2_finito;
