// Loaded with --import by every test script. Same value media uses locally
// (STORAGE_PUBLIC_BASE_URL in discordia-infra/docker-compose.yml); CI sets it too.
process.env.MEDIA_PUBLIC_BASE_URL ??= 'http://localhost:9000/discordia-media';
