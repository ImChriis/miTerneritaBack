-- Eventos con ticketera externa: la entrada se compra en otra web y aqui solo se
-- vende consumo pre-pagado (minimo por persona). NULL = evento normal.
-- Aditiva y re-ejecutable; aplicarla antes de desplegar el codigo (la entidad
-- Event ya lee la columna y sin ella fallan todas las consultas de eventos).
ALTER TABLE `events` ADD COLUMN IF NOT EXISTS `ticketeraUrl` VARCHAR(500) NULL;

-- Marcha atras (solo si se revierte el codigo):
-- ALTER TABLE `events` DROP COLUMN `ticketeraUrl`;
