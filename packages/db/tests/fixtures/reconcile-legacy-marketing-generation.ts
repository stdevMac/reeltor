import {
  getMarketingGenerationOperatorStatus,
  reconcileMarketingGenerationOperator,
} from '../../src/marketing-posts';

const [userId, actorUserId] = process.argv.slice(2);
if (!userId || !actorUserId) {
  throw new Error('user id and actor user id are required');
}

const recovery = await getMarketingGenerationOperatorStatus(userId);
const generation = recovery.generations[0];
if (!generation) throw new Error('legacy generation was not recoverable');

const result = await reconcileMarketingGenerationOperator({
  userId,
  generationReference: generation.generationReference,
  authorityEpoch: generation.authorityEpoch,
  leaseReference: generation.leaseReference,
  outcome: 'confirmed_failure',
  reason: 'Historical provider logs confirm no campaign package was retained.',
  actor: {
    userId: actorUserId,
    email: 'legacy-campaign-operator@test.local',
  },
});

process.stdout.write(JSON.stringify(result));
await globalThis.__reeltorPgClient__?.end({ timeout: 5 });
