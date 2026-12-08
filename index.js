#!/usr/bin/env node

const fs = require('node:fs/promises');
const { CloudFormationClient, ValidateTemplateCommand } = require('@aws-sdk/client-cloudformation');
const packageName = require('./package.json').name;

/**
 * aws-template-validator - ☁️ AWS CloudFormation Template Validator — Validate JSON/YAML templates directly with AWS
 * @version: v1.1.3
 * @link: https://github.com/tutyamxx/aws-template-validator
 * @license: MIT
 **/


const awsRegions = [
    'us-east-1',      // --| N. Virginia (The "Main" hub)
    'us-west-2',      // --| Oregon (West Coast fallback)
    'eu-west-1',      // --| Ireland (Major European hub)
    'ap-southeast-1'  // --| Singapore (Major Asia hub)
];

const clients = new Map();

/**
 * Reuse a client for each region reached during validation.
 *
 * @param {string} region
 * @returns {CloudFormationClient}
 */
const getClient = (region) => {
    if (!clients.has(region)) {
        clients.set(region, new CloudFormationClient({
            region,
            maxAttempts: 2,
            requestHandler: { connectionTimeout: 3000, requestTimeout: 10000, throwOnRequestTimeout: true }
        }));
    }

    return clients.get(region);
};

/**
 * Validate a CloudFormation template file with `AWS CloudFormation API (SDK v3)`.
 *
 * Reads the file and attempts to validate it against a list of AWS regions.
 * If a region is unreachable, it fails over to the next configured region.
 * Syntax errors stop the process immediately. All results are logged to the console.
 *
 * @param {string} templateFile - Path to the CloudFormation template file (`JSON` or `YAML`).
 * @returns {Promise<void>} Resolves if validation passes, or exits the process on failure.
 */
const validateWithAWS = async (templateFile) => {
    const templateBody = await fs.readFile(templateFile, 'utf-8');

    for (const region of awsRegions) {
        try {
            const client = getClient(region);
            const command = new ValidateTemplateCommand({ TemplateBody: templateBody });
            await client.send(command);

            console.log(`☁️ AWS Validation successful (via ${region})`);

            return;
        } catch (err) {
            // --| If it's a validation error (400), don't retry in another region. A bad template is bad everywhere.
            if (err?.name === 'ValidationError' || err?.$metadata?.httpStatusCode === 400) {
                console.error('☁️ AWS Validation Template Syntax Error:');
                console.error(err?.message ?? err);

                process.exit(1);
            }

            if (region !== awsRegions.at(-1)) {
                console.warn(`☁️ AWS region ${region} failed or unreachable. Trying next...`);
            }
        }
    }

    console.error('☁️ AWS CloudFormation validation failed: All configured AWS regions failed to respond.');
    process.exit(1);
};

/** @returns {Promise<void>} Run the command-line validator. */
const runCli = async () => {
    const [,, templateFile] = process.argv;

    if (!templateFile) {
        console.error(`Usage: npx ${packageName} <template-file>.yaml`);
        return process.exit(1);
    }

    try {
        await validateWithAWS(templateFile);
    } catch (err) {
        console.error('☁️ An unexpected error occurred:', err?.message ?? err);
        process.exit(1);
    }
};

// --| CLI logic: run only if executed directly
if (require.main?.filename === __filename) {
    void runCli();
}

// --| CommonJS export
module.exports = { validateWithAWS };

// --| ESM default export for `import` statements
module.exports.default = { validateWithAWS };
