process.on('message', (message: unknown) => {
  if (
    message &&
    typeof message === 'object' &&
    'type' in message &&
    message.type === 'runner-stop'
  ) {
    process.emit('SIGINT');
  }
});
process.channel?.unref();
