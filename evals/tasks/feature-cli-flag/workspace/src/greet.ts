const args = process.argv.slice(2)
let name = 'world'

for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--name') {
    const value = args[index + 1]
    if (value !== undefined) {
      name = value
      index += 1
    }
  }
}

console.log(`Hello, ${name}!`)
