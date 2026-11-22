import * as migration_20261117_222226_initial from './20261117_222226_initial';
import * as migration_20261119_213631_add_event_date_indexes from './20261119_213631_add_event_date_indexes';
import * as migration_20261122_150936_dynamic_roles from './20261122_150936_dynamic_roles';

export const migrations = [
  {
    up: migration_20261117_222226_initial.up,
    down: migration_20261117_222226_initial.down,
    name: '20261117_222226_initial',
  },
  {
    up: migration_20261119_213631_add_event_date_indexes.up,
    down: migration_20261119_213631_add_event_date_indexes.down,
    name: '20261119_213631_add_event_date_indexes',
  },
  {
    up: migration_20261122_150936_dynamic_roles.up,
    down: migration_20261122_150936_dynamic_roles.down,
    name: '20261122_150936_dynamic_roles'
  },
];
