import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { Bookings } from './collections/bookings'
import { Bundles } from './collections/bundles'
import { Categories } from './collections/categories'
import { Customers } from './collections/customers'
import { ItemMaintenance } from './collections/item-maintenance'
import { Items } from './collections/items'
import { Media } from './collections/media'
import { Roles } from './collections/roles'
import { Users } from './collections/users'
import { migrations } from './migrations'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({
  admin: {
    user: Users.slug,
    components: {
      // Rental KPIs, utilization and logistics above Payload's own collection cards.
      beforeDashboard: ['/components/admin/RentalDashboard#RentalDashboard'],
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  collections: [Users, Roles, Media, Categories, Items, Bundles, ItemMaintenance, Customers, Bookings],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: postgresAdapter({
    pool: {
      connectionString: process.env.DATABASE_URL || '',
    },
    // Dev uses schema push; production applies these migrations on boot.
    migrationDir: path.resolve(dirname, 'migrations'),
    prodMigrations: migrations,
  }),
  sharp,
  plugins: [],
})
