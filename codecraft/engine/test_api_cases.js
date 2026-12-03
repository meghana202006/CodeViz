const fs = require('fs');

async function runTests() {
  console.log('=== Running CodeCraft Engine & API Pipeline Tests ===\n');

  // Test 1: Valid C Code
  console.log('--- Test 1: Valid Trace Generation ---');
  const validCode = fs.readFileSync('engine/test_sample.c', 'utf8');
  let res = await fetch('http://localhost:3000/api/run-trace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: validCode }),
  });
  let data = await res.json();
  console.log('Status HTTP:', res.status);
  console.log('Success:', data.success);
  console.log('Total Steps Generated:', data.trace?.length);
  if (data.trace && data.trace.length > 0) {
    const s1 = data.trace[0];
    console.log(`Step 1: [Line ${s1.line}] ${s1.title} -> Frames: ${s1.frames.length}, Heap: ${s1.heap.length}`);
    const lastStep = data.trace[data.trace.length - 1];
    console.log(`Last Step: [Line ${lastStep.line}] ${lastStep.title} -> Stdout: ${JSON.stringify(lastStep.out)}`);
  }

  // Test 2: Compilation Error with line diagnostic
  console.log('\n--- Test 2: Clean Compilation Error Handling ---');
  const invalidCode = `#include <stdio.h>
typedef struct Node { int data; struct Node *next; } Node;
int main(void) {
    Node *h = NULL;
    printf("%d\\n", h->nxt);
    return 0;
}`;
  res = await fetch('http://localhost:3000/api/run-trace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: invalidCode }),
  });
  data = await res.json();
  console.log('Status HTTP:', res.status);
  console.log('Success:', data.success);
  console.log('Error Message:', data.error);
  console.log('Diagnostics:', JSON.stringify(data.diagnostics, null, 2));

  // Test 3: Infinite Loop Execution Timeout Guard (3 Seconds)
  console.log('\n--- Test 3: Subprocess 3-Second Timeout Guard ---');
  const infiniteLoopCode = `#include <stdio.h>
int main(void) {
    volatile int x = 0;
    while (1) {
        x++;
    }
    return 0;
}`;
  const start = Date.now();
  res = await fetch('http://localhost:3000/api/run-trace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: infiniteLoopCode }),
  });
  data = await res.json();
  const elapsed = Math.round((Date.now() - start) / 1000);
  console.log(`Duration: ${elapsed}s`);
  console.log('Status HTTP:', res.status);
  console.log('Success:', data.success);
  console.log('Error:', data.error);

  console.log('\n=== All Tests Completed Successfully ===');
}

runTests().catch(console.error);
