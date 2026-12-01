import { pgTable, text, integer, timestamp } from 'drizzle-orm/pg-core';
import { v4 as uuid } from 'uuid';

export const processSchema = pgTable('process', {
    id: text('id').primaryKey().$defaultFn(() => uuid()).notNull(),
    status: text('status').notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    statusDetails: text('status_details').notNull(),
    isCompleted: integer('is_completed').default(0).notNull(),
    serviceName: text('service_name').notNull(),
    services: text('services').notNull(),
    name: text('name'),
    year: integer('year'),
    lang: text('lang'),
    fullAudioTracks: integer('full_audio_tracks').notNull().default(0),
    trailerPage: text('trailer_page'),
    season: integer('season'),
    callbackUrl: text('callback_url'),
    callbackError: text('callback_error'),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
})

export const trailersSchema = pgTable('trailers', {
    id: text('id').primaryKey().$defaultFn(() => uuid()).notNull(),
    url: text('url').notNull(),
    thumbnailUrl: text('thumbnail_url').notNull(),
    title: text('title'),
    processId: text('process_id').notNull().references(() => processSchema.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
})

export const subtitlesSchema = pgTable('subtitles', {
    id: text('id').primaryKey().$defaultFn(() => uuid()).notNull(),
    language: text('language').notNull(),
    trailerId: text('trailer_id').notNull().references(() => trailersSchema.id, { onDelete: "cascade" }),
    url: text('url').notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
})
