-- Example table. Replace or extend for the task.
CREATE TABLE users (
  id   text PRIMARY KEY,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'member'))
);

INSERT INTO users (id, name, role) VALUES
  ('admin', 'Admin', 'admin'),
  ('anna',  'Anna',  'member'),
  ('ben',   'Ben',   'member');
