/**
 * The mentor's knowledge of C mistakes: GCC's wording -> what happened, why, and how to fix it.
 * Rules are tried in order, so specific ones come before general ones. Anything GCC says that no
 * rule knows still gets its own message shown (see `explainDiagnostic`).
 */
import type { Diagnostic } from '@/lib/types';

/** syntax: the compiler cannot build it; logic: it builds but probably does not do what was meant. */
export type ProblemKind = 'syntax' | 'runtime' | 'logic';

export type Guide = {
  kind: ProblemKind;
  title: string;
  happened: string;
  why: string;
  /** Steps to fix it, in order. */
  fix: string[];
  /** The corrected source line, when it is certain enough to show. */
  after?: string;
  /** The mistake is really on another line (a missing `;` is reported on the line after it). */
  line?: number;
};

type Context = {
  /** The regular expression's groups. */
  m: RegExpMatchArray;
  line: number;
  /** Source text of the reported line, trimmed at the end. */
  text: string;
  lines: string[];
};
type Rule = { test: RegExp; guide: (context: Context) => Guide };

const HEADERS: Record<string, string> = {
  printf: 'stdio.h', scanf: 'stdio.h', puts: 'stdio.h', getchar: 'stdio.h', fgets: 'stdio.h', putchar: 'stdio.h',
  malloc: 'stdlib.h', calloc: 'stdlib.h', realloc: 'stdlib.h', free: 'stdlib.h', exit: 'stdlib.h', atoi: 'stdlib.h', rand: 'stdlib.h',
  strlen: 'string.h', strcpy: 'string.h', strcmp: 'string.h', strcat: 'string.h', memset: 'string.h', memcpy: 'string.h',
  sqrt: 'math.h', pow: 'math.h', isdigit: 'ctype.h', isalpha: 'ctype.h', toupper: 'ctype.h', tolower: 'ctype.h',
  NULL: 'stddef.h', bool: 'stdbool.h', true: 'stdbool.h', false: 'stdbool.h', INT_MAX: 'limits.h', INT_MIN: 'limits.h',
};

/** The line without comments and trailing spaces (good enough for one line of student code). */
export const codeOf = (text: string) => text.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '').trimEnd();

/** The closest earlier line with code on it, 1-based; 0 when there is none. */
function previousCodeLine(lines: string[], line: number): number {
  for (let n = line - 1; n >= 1; n -= 1) if (codeOf(lines[n - 1] ?? '').trim()) return n;
  return 0;
}

function missingSemicolon({ m, line, text, lines }: Context): Guide {
  const before = m[1] ?? '';
  // GCC notices at the next word, so when that word starts its line the `;` belongs on the line above.
  const startsLine = Boolean(before) && text.trimStart().startsWith(before);
  const previous = previousCodeLine(lines, line);
  const above = startsLine && previous > 0 && !/[;{}:,]$/.test(codeOf(lines[previous - 1]).trim());
  const at = above ? previous : line;
  const code = codeOf(lines[at - 1] ?? '');
  const unfinished = !/[;{}]$/.test(code.trim());
  return {
    kind: 'syntax',
    title: 'Missing semicolon ;',
    happened: above
      ? `Line ${at} has no ; at its end. The compiler only noticed on line ${line}, at '${before}'.`
      : `The statement on line ${at} is not finished with a ;`,
    why: 'In C, a line break does not end a statement. Only ; does. Without it the compiler glues this line to the next one, and the result makes no sense.',
    fix: [`Go to the end of line ${at}.`, 'Type a semicolon ;'],
    line: at,
    ...(unfinished ? { after: `${code};` } : {}),
  };
}

const RULES: Rule[] = [
  /* ------------------------------------------------------------ syntax and compile errors */
  { test: /^expected (?:',' or )?';'(?!,)(?: before '([^']+)')?/, guide: missingSemicolon },
  { test: /expected '=', ',', ';', 'asm' or '__attribute__' before '([^']+)'/, guide: missingSemicolon },
  {
    test: /^expected ';', identifier or '\('/,
    guide: ({ line, lines }) => {
      const at = previousCodeLine(lines, line) || line;
      const code = codeOf(lines[at - 1] ?? '');
      return {
        kind: 'syntax',
        title: 'Missing semicolon after the struct }',
        happened: `The struct definition ends on line ${at} without a ;`,
        why: 'Unlike a function, a struct definition must have a ; after its closing }.',
        fix: [`Add ; after the } on line ${at}.`],
        line: at,
        ...(code.trim().endsWith('}') ? { after: `${code};` } : {}),
      };
    },
  },
  {
    test: /expected declaration or statement at end of input/,
    guide: () => ({
      kind: 'syntax',
      title: 'Missing closing brace }',
      happened: 'The file ended while a { was still open.',
      why: 'Every { needs its own }. One is missing, so the compiler thinks the function (or loop, or if) never finished.',
      fix: ['Check each function, loop and if: count its { and }.', 'Add the missing } where that block should end. Often it is the last line of main.'],
    }),
  },
  {
    // Two values next to each other: f(a b), printf("%d" x). GCC suggests closing the bracket, which is wrong here.
    test: /expected '\)' before (?:'(\w+)'|(string|numeric) constant)/,
    guide: ({ m, line, text }) => {
      const gap = m[1] ? new RegExp(`(["'\\w)\\]])(\\s+)(${m[1]}\\b)`).exec(codeOf(text).replace(/"[^"]*"/g, (quoted) => `"${'_'.repeat(quoted.length - 2)}"`)) : null;
      const code = codeOf(text);
      return {
        kind: 'syntax',
        title: 'Missing comma , between two values',
        happened: `On line ${line} two values stand next to each other with nothing between them${m[1] ? `, just before ${m[1]}` : ''}.`,
        why: 'Inside ( ), the values given to a function are separated by commas. In a calculation there must be an operator such as + or < between them.',
        fix: [`Put a , ${m[1] ? `before ${m[1]}` : 'between the two values'}.`, 'If it is a calculation or a condition, put the missing operator there instead.'],
        // The same text when the comma's place is not certain, so GCC's ) is not offered.
        after: gap ? `${code.slice(0, gap.index + 1)},${code.slice(gap.index + 1)}` : code,
      };
    },
  },
  {
    test: /expected '\)'/,
    guide: ({ line }) => ({
      kind: 'syntax',
      title: 'Missing closing bracket )',
      happened: `A ( on line ${line} is never closed.`,
      why: 'Every ( needs its own ). The compiler met something else while it was still inside the brackets.',
      fix: ['Count the ( and ) on this line.', 'Add the missing ) where the condition or the call ends.'],
    }),
  },
  {
    test: /missing terminating (["']) character/,
    guide: ({ m, line }) => ({
      kind: 'syntax',
      title: `Text is not closed with ${m[1]}`,
      happened: `A text on line ${line} starts with ${m[1]} but has no closing ${m[1]}.`,
      why: 'Text in C must start and end with the same quote, on the same line.',
      fix: [`Add the closing ${m[1]} at the end of the text, before any ) or ;`],
    }),
  },
  {
    test: /^(.+): No such file or directory/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `Header ${m[1]} was not found`,
      happened: `#include asks for ${m[1]}, but the compiler has no such file.`,
      why: 'The name is usually misspelled, or it is a file that is not part of this program.',
      fix: ['Check the spelling. The common ones are stdio.h, stdlib.h, string.h and math.h.'],
    }),
  },
  {
    test: /undefined reference to 'main'/,
    guide: () => ({
      kind: 'syntax',
      title: 'The program has no main()',
      happened: 'No main function was found.',
      why: 'A C program starts in main. Without it there is nowhere to begin.',
      fix: ['Add int main(void) { ... return 0; } and call your functions from it.', 'Check the spelling: it is main, all lowercase.', 'Or use "Run this function on its own" on the function you want to see.'],
    }),
  },
  {
    test: /undefined reference to '([^']+)'/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `${m[1]}() is called but never written`,
      happened: `The program calls ${m[1]}, but no function with that name has a body { ... }.`,
      why: 'A line like int f(int); only promises that the function exists. Its code must still be written somewhere.',
      fix: [`Write the function ${m[1]} with its body.`, 'If you did write it, check that both names are spelled exactly the same.'],
    }),
  },
  {
    test: /implicit declaration of function '([^']+)'(?:; did you mean '([^']+)')?/,
    guide: ({ m }) => {
      const header = HEADERS[m[1]];
      return {
        kind: 'syntax',
        title: `Unknown function ${m[1]}()`,
        happened: `${m[1]} is called, but the compiler has not seen a function with that name.`,
        why: header
          ? `${m[1]} lives in a library, and the program does not include its header.`
          : 'C reads a file from top to bottom, and capital letters matter. The name is misspelled, or the function is written further down.',
        fix: header
          ? [`Add #include <${header}> at the top of the file.`]
          : [
              ...(m[2] ? [`Did you mean ${m[2]}? Change ${m[1]} to ${m[2]}.`] : []),
              `If ${m[1]} is your own function, write it above the place that calls it (or add its prototype there).`,
            ],
      };
    },
  },
  {
    test: /'([^']+)' undeclared(?:.*did you mean '([^']+)')?/,
    guide: ({ m }) => {
      const header = HEADERS[m[1]];
      return {
        kind: 'syntax',
        title: `'${m[1]}' does not exist here`,
        happened: `The program uses ${m[1]}, but no variable with that name was created before this line.`,
        why: header
          ? `${m[1]} is defined in ${header}, which is not included.`
          : 'A variable must be declared (int x;) before it is used, with exactly the same spelling. One declared inside { } only exists inside those braces.',
        fix: header
          ? [`Add #include <${header}> at the top of the file.`]
          : [
              ...(m[2] ? [`Did you mean ${m[2]}? Change ${m[1]} to ${m[2]}.`] : ['Check the spelling against the place where you declared it.']),
              `If it is new, declare it first, for example int ${m[1]} = 0;`,
            ],
      };
    },
  },
  {
    test: /unknown type name '([^']+)'(?:; did you mean '([^']+)')?/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `Unknown type '${m[1]}'`,
      happened: `${m[1]} is used like a type (as int is), but the compiler does not know it.`,
      why: HEADERS[m[1]] ? `${m[1]} is defined in ${HEADERS[m[1]]}, which is not included.` : 'The type is misspelled, is defined further down, or is a struct that needs the word struct in front of it.',
      fix: HEADERS[m[1]]
        ? [`Add #include <${HEADERS[m[1]]}> at the top of the file.`]
        : [...(m[2] ? [`Try ${m[2]} instead.`] : []), `If it is a struct, write struct ${m[1]}, or give it the short name with typedef.`, 'Define the type above the first line that uses it.'],
    }),
  },
  {
    test: /'([^']+)' has no member named '([^']+)'(?:; did you mean '([^']+)')?/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `${m[1]} has no field '${m[2]}'`,
      happened: `The program asks for a field called ${m[2]}, but ${m[1]} was not defined with one.`,
      why: 'Field names must match the struct definition exactly.',
      fix: [m[3] ? `Change ${m[2]} to ${m[3]}.` : `Look at the definition of ${m[1]} and use one of its fields, or add ${m[2]} to it.`],
    }),
  },
  {
    test: /'([^']+)' is a pointer; did you mean to use '->'/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: 'Use -> here, not .',
      happened: `${m[1]} is a pointer to a struct, but its field is reached with a dot.`,
      why: 'The dot works on a struct itself. A pointer only holds the address, so C needs -> to follow it and then take the field.',
      fix: ['Replace the . with ->'],
    }),
  },
  {
    test: /too (few|many) arguments to function '([^']+)'(?:; expected (\d+), have (\d+))?/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `Too ${m[1]} values given to ${m[2]}()`,
      happened: m[3] ? `${m[2]} takes ${m[3]}, but this call gives it ${m[4]}.` : `This call does not match the parameters of ${m[2]}.`,
      why: 'A call must give exactly one value for each parameter in the function’s definition.',
      fix: [`Look at the first line of ${m[2]} and pass one value for each parameter, in the same order.`],
    }),
  },
  {
    test: /(?:redefinition of|redeclaration of|conflicting types for) '([^']+)'/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `'${m[1]}' is defined twice`,
      happened: `${m[1]} already exists, and this line defines it again.`,
      why: 'A name can be created only once in the same block, and a function’s prototype must match its definition.',
      fix: ['To change an existing variable, leave out the type: x = 5; not int x = 5;', 'If they are two different things, give one of them another name.'],
    }),
  },
  {
    test: /makes (pointer from integer|integer from pointer) without a cast/,
    guide: ({ m }) => {
      const toPointer = m[1].startsWith('pointer');
      return {
        kind: 'syntax',
        title: 'A number and an address are mixed up',
        happened: toPointer ? 'A plain number is put where an address (a pointer) is expected.' : 'An address (a pointer) is put where a plain number is expected.',
        why: 'int x holds a value. int *p holds the place where a value lives. C does not turn one into the other.',
        fix: toPointer
          ? ['To store the address of x, write &x.', "For text, use double quotes: \"a\" is text, 'a' is a single character."]
          : ['To get the value a pointer points at, write *p.', 'For one element of an array, write a[i].'],
      };
    },
  },
  {
    test: /incompatible (?:pointer )?types?|from incompatible pointer/,
    guide: () => ({
      kind: 'syntax',
      title: 'The types do not match',
      happened: 'A value of one type is put where a different type is expected.',
      why: 'C checks that both sides fit, for example that a Node * receives a Node * and not an int *.',
      fix: ['Compare the type on the left with the type on the right.', 'Check for a missing or extra * or &.'],
    }),
  },
  {
    test: /lvalue required as (?:left operand of assignment|[^ ]+)/,
    guide: () => ({
      kind: 'syntax',
      title: 'This cannot be given a value',
      happened: 'The left side of = is not something that can store a value.',
      why: '= puts the right side into the left side, so the left side must be a variable, a field or an array element.',
      fix: ['Put the variable on the left: x = a + b; not a + b = x;', 'To compare two values, use == instead of ='],
    }),
  },
  {
    test: /assignment to expression with array type/,
    guide: () => ({
      kind: 'syntax',
      title: 'An array cannot be assigned with =',
      happened: 'The program tries to copy into a whole array with =',
      why: 'In C, = does not copy arrays or text.',
      fix: ['For text, use strcpy(name, "text"); with #include <string.h>.', 'For other arrays, copy the elements one by one in a loop.'],
    }),
  },
  {
    test: /'else' without a previous 'if'/,
    guide: () => ({
      kind: 'syntax',
      title: 'This else has no if',
      happened: 'The else does not come straight after an if.',
      why: 'Usually there is a ; right after the if condition, or a } that closes too early, so the if already ended.',
      fix: ['Remove any ; after if ( ... )', 'Check that the if block { ... } ends right before else.'],
    }),
  },
  {
    test: /(break|continue) statement not within/,
    guide: ({ m }) => ({
      kind: 'syntax',
      title: `${m[1]} is outside a loop`,
      happened: `${m[1]} is used where there is no loop around it.`,
      why: `${m[1]} only makes sense inside for, while or do${m[1] === 'break' ? ' (or switch)' : ''}. A } may have closed the loop too early.`,
      fix: ['Check where the loop’s closing } is.', `Move ${m[1]} inside the loop.`],
    }),
  },
  {
    test: /^expected (.+) before '?(.+?)'?(?: token)?$/,
    guide: ({ m, line, text, lines }) => {
      const previous = previousCodeLine(lines, line);
      const first = text.trimStart().startsWith(m[2]);
      return {
        kind: 'syntax',
        title: `Something is missing before '${m[2]}'`,
        happened: `The compiler was reading line ${line} and did not expect '${m[2]}' there. It was looking for ${m[1]}.`,
        why: 'Usually a bracket, a brace, an operator or a semicolon just before this point is missing or extra.',
        fix: [`Look at what comes right before '${m[2]}'.`, ...(first && previous ? [`Also check the end of line ${previous}.`] : [])],
      };
    },
  },

  /* ------------------------------------------------------------ it compiles, but the logic looks wrong */
  {
    test: /suggest parentheses around assignment used as truth value/,
    guide: ({ text }) => {
      // `if (x = 5)`: show the corrected line when there is exactly one lone `=`.
      const lone = text.match(/[^=!<>+\-*/%&|^]=(?!=)/g) ?? [];
      return {
        kind: 'logic',
        title: 'Used = instead of ==',
        happened: 'This condition does not compare. It stores the right side in the variable, and then tests that value.',
        why: '= means "put into", == means "is equal to". With = the variable is overwritten, and the condition is true for anything except 0.',
        fix: ['Change = to == in the condition.'],
        ...(lone.length === 1 && /^\s*(?:else\s+)?(?:if|while)\b/.test(text) ? { after: text.replace(/([^=!<>+\-*/%&|^])=(?!=)/, '$1==') } : {}),
      };
    },
  },
  {
    test: /suggest braces around empty body in an? '(\w+)'|this '(\w+)' clause does not guard/,
    guide: ({ m, text }) => {
      const word = m[1] ?? m[2];
      const stray = /^(\s*(?:else\s+)?(?:if|while|for)\s*\(.*\))\s*;/.exec(text);
      return stray
        ? {
            kind: 'logic',
            title: `The ; after ${word} cuts off its body`,
            happened: `The ${word} on this line ends at the ; so it controls nothing. The code after it runs no matter what.`,
            why: `A ; on its own is an empty statement, and that empty statement became the whole body of the ${word}.`,
            fix: [`Remove the ; right after the ) of the ${word}.`],
            after: text.replace(/^(\s*(?:else\s+)?(?:if|while|for)\s*\(.*\))\s*;/, '$1'),
          }
        : {
            kind: 'logic',
            title: `Only one line belongs to this ${word}`,
            happened: `The lines below look like they belong to the ${word}, but only the first one does.`,
            why: 'C ignores indentation. Without { } only the next statement is controlled.',
            fix: [`Put { after the ${word} condition and } after the last line that should belong to it.`],
          };
    },
  },
  {
    test: /control reaches end of non-void function/,
    guide: ({ line, lines }) => {
      let name = '';
      for (let n = line; n >= 1 && !name; n -= 1) name = /^[A-Za-z_][\w\s*]*?\b([A-Za-z_]\w*)\s*\([^;]*$/.exec(lines[n - 1] ?? '')?.[1] ?? '';
      return {
        kind: 'logic',
        title: `${name ? `${name}()` : 'A function'} can end without returning a value`,
        happened: 'The function promises to give back a value, but it can reach its closing } without a return.',
        why: 'The caller then receives a leftover garbage value, so the result can look random.',
        fix: ['Add return with the right value at the end of the function.', 'Check that every if / else path also returns something.', 'If it should not give anything back, make it void.'],
      };
    },
  },
  {
    test: /format '([^']+)' expects argument of type '([^']+)', but argument \d+ has type '([^']+)'/,
    guide: ({ m, text }) => /\w*scanf\s*\(/.test(text) && m[2].includes('*') && !m[3].includes('*')
      ? {
          kind: 'runtime',
          title: 'scanf needs & before the variable',
          happened: `scanf was given the value of the variable (${m[3]}), not its address.`,
          why: 'scanf must know where to store what you type. Without & it treats the old value as an address and writes there, which usually crashes the program.',
          fix: ['Put & in front of the variable: scanf("%d", &x);', 'Text arrays (char name[20]) are the exception: they need no &.'],
        }
      : {
          kind: 'logic',
          title: `${m[1]} does not match the value`,
          happened: `${m[1]} expects ${m[2]}, but the value given is ${m[3]}.`,
          why: 'printf and scanf trust the format letters. With the wrong one they misread the memory and print garbage, or crash.',
          fix: ['Use the letter for the type: %d int, %f float/double, %c char, %s text, %ld long, %p address.', 'In scanf, use %lf for a double.'],
        },
  },
  {
    test: /format '([^']+)' expects a matching|too many arguments for format/,
    guide: () => ({
      kind: 'logic',
      title: 'The % signs and the values do not match up',
      happened: 'The number of % codes in the text is different from the number of values after it.',
      why: 'Each % code takes one value, in order. A missing value prints garbage, and an extra one is ignored.',
      fix: ['Count the % codes, and pass exactly that many values.'],
    }),
  },
  {
    test: /statement with no effect|value computed is not used/,
    guide: ({ text }) => ({
      kind: 'logic',
      title: 'This line does nothing',
      happened: 'The line calculates or compares something and then throws the result away.',
      why: /==/.test(text) ? '== only compares. To store a value, use a single =' : 'x + 1; does not change x. The result has to be stored.',
      fix: /==/.test(text) ? ['Change == to = if you meant to store the value.'] : ['Store the result: x = x + 1; or x++;'],
    }),
  },
  {
    test: /'([^']+)' (?:is|may be) used uninitialized/,
    guide: ({ m }) => ({
      kind: 'logic',
      title: `${m[1]} is used before it has a value`,
      happened: `The program reads ${m[1]}, but nothing was stored in it yet.`,
      why: 'C does not set variables to 0 for you. A new variable holds whatever bytes were left in memory.',
      fix: [`Give ${m[1]} a value first, for example = 0, when you declare it.`],
    }),
  },
  {
    test: /division by zero/,
    guide: () => ({
      kind: 'runtime',
      title: 'Division by zero',
      happened: 'This line divides by 0.',
      why: 'Dividing a whole number by 0 has no answer, so the program is stopped.',
      fix: ['Change the number you divide by, or check that it is not 0 first.'],
    }),
  },
  {
    test: /infinite recursion detected/,
    guide: ({ text }) => ({
      kind: 'logic',
      title: 'The function calls itself forever',
      happened: `${/(\w+)\s*\(/.exec(text)?.[1] ?? 'This function'} always calls itself again, on every path.`,
      why: 'Recursion needs a base case: a simple situation where it returns without calling itself.',
      fix: ['Add a base case at the top, for example if (n <= 1) return 1;', 'Check that each call moves closer to that case.'],
    }),
  },
  {
    test: /comparison of unsigned expression in '([^']+)' is always (true|false)/,
    guide: ({ m }) => ({
      kind: 'logic',
      title: `This condition is always ${m[2]}`,
      happened: `An unsigned number is tested with ${m[1]}, and that is always ${m[2]}.`,
      why: 'An unsigned number can never be negative. Counting down past 0 jumps to a huge number instead.',
      fix: ['Use int instead of unsigned for this variable.'],
    }),
  },
  {
    test: /(?:logical '(?:and|or)'|self-comparison|comparison is|comparisons).*always (?:evaluates to )?(true|false)/,
    guide: ({ m }) => ({
      kind: 'logic',
      title: `This condition is always ${m[1]}`,
      happened: `Whatever the values are, the result of this test is ${m[1]}.`,
      why: 'The parts contradict or repeat each other, like x > 5 && x < 3, or a variable compared with itself.',
      fix: ['Read the condition out loud with a real number in place of the variable.', 'Check whether && should be ||, or whether a < or > points the wrong way.'],
    }),
  },
  {
    test: /duplicated 'if' condition/,
    guide: () => ({
      kind: 'logic',
      title: 'The same condition is tested twice',
      happened: 'This else if repeats a condition from above, so it can never run.',
      why: 'When the condition is true, the first branch already took it.',
      fix: ['Change this condition to the case you meant to handle.'],
    }),
  },
  {
    test: /comparison with string literal/,
    guide: () => ({
      kind: 'logic',
      title: 'Text cannot be compared with ==',
      happened: 'This compares the addresses of two texts, not their letters.',
      why: 'A text in C is an array of characters, and == only checks whether both start at the same place in memory.',
      fix: ['Use strcmp(a, b) == 0 to test for equal text, with #include <string.h>.'],
    }),
  },
  {
    test: /this statement may fall through/,
    guide: () => ({
      kind: 'logic',
      title: 'This case runs into the next one',
      happened: 'There is no break at the end of this case.',
      why: 'Without break, a switch keeps going and also runs the next case.',
      fix: ['Add break; at the end of the case.'],
    }),
  },
  {
    test: /pointer '([^']+)' (?:may be )?used after 'free'/,
    guide: ({ m }) => ({
      kind: 'runtime',
      title: `${m[1]} is used after free`,
      happened: `The memory behind ${m[1]} was given back with free, and this line still uses it.`,
      why: 'After free that memory no longer belongs to you. It may already hold something else.',
      fix: ['Move free to after the last use.', `Set ${m[1]} = NULL; right after free, so a mistake is easy to spot.`],
    }),
  },
  {
    test: /(?:returns? address of local variable) '?([^' ]*)'?|function returns address of local variable/,
    guide: () => ({
      kind: 'runtime',
      title: 'Returns the address of a local variable',
      happened: 'The function gives back a pointer to one of its own variables.',
      why: 'Local variables disappear when the function ends, so the caller gets an address with nothing valid behind it.',
      fix: ['Create the memory with malloc and return that pointer.', 'Or return the value itself instead of its address.'],
    }),
  },
  {
    test: /array subscript (-?\d+) is (?:above|below|outside) array bounds/,
    guide: ({ m }) => ({
      kind: 'runtime',
      title: `Index ${m[1]} is outside the array`,
      happened: `This line uses position ${m[1]}, which the array does not have.`,
      why: 'An array of n elements has positions 0 to n - 1.',
      fix: ['Use an index from 0 to n - 1.'],
    }),
  },
  {
    test: /comparison of integer expressions of different signedness/,
    guide: () => ({
      kind: 'logic',
      title: 'A signed and an unsigned number are compared',
      happened: 'One side can be negative, the other cannot.',
      why: 'C turns the negative number into a huge positive one before comparing, so the test can go wrong.',
      fix: ['Use the same type on both sides, for example int n = (int)strlen(s);'],
    }),
  },
  {
    test: /(?:unused (variable|parameter) '([^']+)'|(?:variable|parameter) '([^']+)' set but not used)/,
    guide: ({ m }) => ({
      kind: 'logic',
      title: `'${m[2] ?? m[3]}' is never used`,
      happened: `${m[2] ?? m[3]} is created, but its value is never read.`,
      why: 'It does no harm by itself, but often a line that should use it is missing, or another name was typed by mistake.',
      fix: ['Use it where you meant to, or remove it.'],
    }),
  },
];

/** Explains one compiler message. Unknown messages are shown as they are, with general advice. */
export function explainDiagnostic(diagnostic: Diagnostic, lines: string[]): Guide {
  const message = diagnostic.message.replace(/\s*\[-W[^\]]*\]\s*$/, '');
  const text = (lines[diagnostic.line - 1] ?? '').trimEnd();
  for (const rule of RULES) {
    const m = message.match(rule.test);
    if (!m) continue;
    const guide = rule.guide({ m, line: diagnostic.line, text, lines });
    return diagnostic.suggestion && !guide.after ? { ...guide, after: diagnostic.suggestion } : guide;
  }
  return {
    kind: diagnostic.severity === 'error' ? 'syntax' : 'logic',
    title: message.charAt(0).toUpperCase() + message.slice(1),
    happened: diagnostic.severity === 'error' ? `The compiler could not understand line ${diagnostic.line}.` : `The compiler finds line ${diagnostic.line} suspicious.`,
    why: 'The compiler message below says what it met. Ask the mentor to put it in simple words.',
    fix: [diagnostic.fix ?? `Compare line ${diagnostic.line} and the line above it with a similar line that works.`],
    ...(diagnostic.suggestion ? { after: diagnostic.suggestion } : {}),
  };
}
