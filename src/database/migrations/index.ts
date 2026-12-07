import { EnablePostgis1764547200000 } from './1764547200000-EnablePostgis.js';
import { CreateCommandOperations1764633600000 } from './1764633600000-CreateCommandOperations.js';
import { CreateAuthentication1764720000000 } from './1764720000000-CreateAuthentication.js';
import { AuthLinkingAndApple1764806400000 } from './1764806400000-AuthLinkingAndApple.js';
import { CreatePlaces1764892800000 } from './1764892800000-CreatePlaces.js';
import { CreateFormatSuggestions1764979200000 } from './1764979200000-CreateFormatSuggestions.js';
import { CreateSessions1765065600000 } from './1765065600000-CreateSessions.js';
import { DiscoveryIndexes1765152000000 } from './1765152000000-DiscoveryIndexes.js';
import { ParticipationRequests1765238400000 } from './1765238400000-ParticipationRequests.js';
import { NotificationsAndSync1765324800000 } from './1765324800000-NotificationsAndSync.js';
import { UserCommands1765411200000 } from './1765411200000-UserCommands.js';
import { PushDelivery1765497600000 } from './1765497600000-PushDelivery.js';
import { UserBlocks1765584000000 } from './1765584000000-UserBlocks.js';
import { AccountDeletion1765670400000 } from './1765670400000-AccountDeletion.js';
import { WebPlatform1765756800000 } from './1765756800000-WebPlatform.js';
import { SessionScoreboard1765843200000 } from './1765843200000-SessionScoreboard.js';

/**
 * Ordered list of migrations. Migrations are registered explicitly (no file
 * globs) so the same list works in compiled output, tests and bundled
 * serverless deployments. Append new migrations at the end.
 */
export const migrations = [
  EnablePostgis1764547200000,
  CreateCommandOperations1764633600000,
  CreateAuthentication1764720000000,
  AuthLinkingAndApple1764806400000,
  CreatePlaces1764892800000,
  CreateFormatSuggestions1764979200000,
  CreateSessions1765065600000,
  DiscoveryIndexes1765152000000,
  ParticipationRequests1765238400000,
  NotificationsAndSync1765324800000,
  UserCommands1765411200000,
  PushDelivery1765497600000,
  UserBlocks1765584000000,
  AccountDeletion1765670400000,
  WebPlatform1765756800000,
  SessionScoreboard1765843200000,
];
