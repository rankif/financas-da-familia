-- Última importação em que esta linha veio: a que não voltou no arquivo novo pode ter sido mudada ou retirada pelo banco.
ALTER TABLE import_lines ADD COLUMN last_import INTEGER;
-- Centavos entre o total do arquivo e a soma das linhas dele.
ALTER TABLE imports ADD COLUMN rounding INTEGER NOT NULL DEFAULT 0;
