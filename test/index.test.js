const { CloudFormationClient, ValidateTemplateCommand } = require('@aws-sdk/client-cloudformation');
const { mockClient } = require('aws-sdk-client-mock');
const fs = require('node:fs/promises');
const { validateWithAWS } = require('../index');

// --| Initialize the AWS Mock
const cloudFormationMock = mockClient(CloudFormationClient);

// --| Mock Templates: Large Valid YAML
const validYaml = `
    AWSTemplateFormatVersion: '2010-09-09'
    Description: A robust production-ready S3 bucket with encryption.
    Parameters:
    BucketName:
        Type: String
        Default: my-unique-app-bucket
    Resources:
    S3Bucket:
        Type: 'AWS::S3::Bucket'
        Properties:
        BucketName: !Ref BucketName
        BucketEncryption:
            ServerSideEncryptionConfiguration:
            - ServerSideEncryptionByDefault:
                SSEAlgorithm: AES256
    Outputs:
    BucketArn:
        Value: !GetAtt S3Bucket.Arn
`;

// --| Mock Templates: Large Invalid YAML (Malformed Syntax)
const invalidYaml = `
    AWSTemplateFormatVersion: '2010-09-09'
    Resources:
    MyInstance:
        Type: 'AWS::EC2::Instance'
        Properties:
        ImageId: ami-0c55b159cbfafe1f0
        InstanceType: t2.micro
        KeyName: [This bracket is never closed so the YAML is broken
        SecurityGroups:
            - "default"
`;

// --| Mock Templates: Large Valid JSON
const validJson = JSON.stringify({
    AWSTemplateFormatVersion: "2010-09-09",
    Description: "VPC Infrastructure",
    Resources: {
        MyVPC: {
            Type: "AWS::EC2::VPC",
            Properties: {
                CidrBlock: "10.0.0.0/16",
                EnableDnsSupport: true,
                EnableDnsHostnames: true
            }
        }
    }
}, null, 2);

// --| Mock Templates: Malformed JSON (Syntax Error)
const invalidJson = `{
    "AWSTemplateFormatVersion": "2010-09-09",
    "Resources": {
        "MyBucket": {
            "Type": "AWS::S3::Bucket",
            "Properties": {
                "BucketName": "missing-closing-braces"
        }
    }
`;

describe('CloudFormation Validator Tests', () => {
    beforeEach(() => {
        cloudFormationMock.reset();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        // --| Mock process.exit to throw an error to halt the async loop during tests
        jest.spyOn(process, 'exit').mockImplementation((code) => {
            throw new Error(`Process.exit called with ${code}`);
        });
    });

    afterEach(() => jest.restoreAllMocks());

    it('Should succeed when provided a large valid YAML template', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(validYaml);
        cloudFormationMock.on(ValidateTemplateCommand).resolves({});

        await validateWithAWS('valid.yaml');

        expect(fs.readFile).toHaveBeenCalledWith('valid.yaml', 'utf-8');
        expect(cloudFormationMock.commandCalls(ValidateTemplateCommand, { TemplateBody: validYaml })).toHaveLength(1);
        expect(cloudFormationMock.calls()).toHaveLength(1);
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('AWS Validation successful (via us-east-1)'));
    });

    it('Should fail immediately and exit on a 400 Validation Error', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(invalidYaml);

        const awsError = new Error('Template format error: YAML not well-formed');
        awsError.name = 'ValidationError';

        cloudFormationMock.on(ValidateTemplateCommand).rejects(awsError);

        await expect(validateWithAWS('invalid.yaml')).rejects.toThrow('Process.exit called with 1');

        expect(cloudFormationMock.calls()).toHaveLength(1);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('AWS Validation Template Syntax Error:'));
        expect(process.exit).toHaveBeenCalledWith(1);
    });

    it('Should succeed when provided a valid JSON template', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(validJson);
        cloudFormationMock.on(ValidateTemplateCommand).resolves({});

        await validateWithAWS('valid.json');

        expect(cloudFormationMock.calls()).toHaveLength(1);
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('AWS Validation successful (via us-east-1)'));
    });

    it('Should fail immediately and exit on a malformed JSON template', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(invalidJson);
        const awsError = new Error('Template format error: JSON not well-formed');
        awsError.$metadata = { httpStatusCode: 400 };

        cloudFormationMock.on(ValidateTemplateCommand).rejects(awsError);

        await expect(validateWithAWS('invalid.json')).rejects.toThrow('Process.exit called with 1');

        expect(cloudFormationMock.calls()).toHaveLength(1);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('AWS Validation Template Syntax Error:'));
        expect(process.exit).toHaveBeenCalledWith(1);
    });

    it('Should fail-over to the next region on network/timeout errors', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(validYaml);

        // --| Fail us-east-1 once, succeed on us-west-2
        cloudFormationMock.on(ValidateTemplateCommand).rejectsOnce(new Error('Network Error')).resolves({});

        await validateWithAWS('valid.yaml');

        expect(cloudFormationMock.calls()).toHaveLength(2);
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('AWS region us-east-1 failed or unreachable'));
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('AWS Validation successful (via us-west-2)'));
    });

    it('Reports validation errors without a message', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(invalidJson);
        const error = new Error();

        error.name = 'ValidationError';
        error.message = undefined;

        cloudFormationMock.on(ValidateTemplateCommand).rejects(error);

        await expect(validateWithAWS('invalid.json')).rejects.toThrow('Process.exit called with 1');
        expect(console.error).toHaveBeenCalledWith(error);
    });

    it('Reuses the regional client across validations', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(validJson);
        cloudFormationMock.on(ValidateTemplateCommand).resolves({});

        await validateWithAWS('first.json');
        await validateWithAWS('second.json');

        expect(cloudFormationMock.call(1).thisValue).toBe(cloudFormationMock.call(0).thisValue);
    });

    it('Should log error and exit if all regions fail', async () => {
        jest.spyOn(fs, 'readFile').mockResolvedValue(validYaml);

        // --| All regions return a non-400 error
        cloudFormationMock.on(ValidateTemplateCommand).rejects(new Error('Service Unavailable'));

        await expect(validateWithAWS('valid.yaml')).rejects.toThrow('Process.exit called with 1');

        expect(console.warn).toHaveBeenCalledTimes(3);
        expect(cloudFormationMock.calls()).toHaveLength(4);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('AWS CloudFormation validation failed: All configured AWS regions failed to respond.'));
        expect(process.exit).toHaveBeenCalledWith(1);
    });
});

describe('CLI', () => {
    const entryPoint = require.resolve('../index');

    beforeEach(() => {
        jest.replaceProperty(require.main, 'filename', entryPoint);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(process, 'exit').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('Prints usage when no file is supplied', () => {
        jest.replaceProperty(process, 'argv', ['node', 'index.js']);
        jest.isolateModules(() => require(entryPoint));

        expect(console.error).toHaveBeenCalledWith('Usage: npx aws-template-validator <template-file>.yaml');
        expect(process.exit).toHaveBeenCalledWith(1);
    });

    it.each([new Error('File unavailable'), 'File unavailable'])('Reports file errors (%p)', async (error) => {
        jest.replaceProperty(process, 'argv', ['node', 'index.js', 'missing.yaml']);
        jest.spyOn(fs, 'readFile').mockRejectedValue(error);
        jest.isolateModules(() => require(entryPoint));

        await new Promise((resolve) => setImmediate(resolve));

        expect(fs.readFile).toHaveBeenCalledWith('missing.yaml', 'utf-8');
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('unexpected error'), 'File unavailable');
        expect(process.exit).toHaveBeenCalledWith(1);
    });
});
